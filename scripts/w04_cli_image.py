#!/usr/bin/env python3
"""Build a CLI diagnostic image from an existing Avenrail checkout, not a new runtime.

Requires Docker and Python 3.12. Never logs in or pushes unless --push is explicit.
The existing CLI Dockerfile is reused with only pinned Node/uv supply inputs.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import uuid

DEFAULT_COMMIT='dcc0f1fa0b7d0f90545f76649fdfc1a1b2e32009'
DIGEST=r'@sha256:[a-f0-9]{64}'
ENTRY=['/usr/bin/tini','--','node','/opt/avenrail/lib/cli/cli.js']


def run(args, **kwargs):
    return subprocess.run(args, check=True, text=True, capture_output=True, **kwargs).stdout.strip()


def recipe(source, node_image, uv_image):
    if not re.fullmatch(r'docker.io/library/node'+DIGEST,node_image):
        raise ValueError('Node input must be an official docker.io/library/node@sha256 digest')
    if not re.fullmatch(r'ghcr.io/astral-sh/uv'+DIGEST,uv_image):
        raise ValueError('uv input must be an official ghcr.io/astral-sh/uv@sha256 digest')
    parent='FROM node:22-bookworm-slim\n'
    installer='    && curl -LsSf https://astral.sh/uv/install.sh | UV_INSTALL_DIR=/usr/local/bin sh \\\n'
    if source.count(parent)!=1 or source.count(installer)!=1:
        raise ValueError('CLI runtime recipe changed; review it before using this adapter')
    # Preserve the upstream recipe: no Chrome layer or duplicate CLI builder.
    source=source.replace(parent,'FROM '+node_image+'\nCOPY --from='+uv_image+' /uv /uvx /usr/local/bin/\n',1)
    return source.replace(installer,'',1)


def cleanup_owned(name, token):
    query=['docker','container','ls','--all','--quiet','--no-trunc','--filter','name=^/'+name+'$']
    ids=run(query,timeout=20).splitlines()
    if not ids: return
    if len(ids)!=1 or not re.fullmatch(r'[a-f0-9]{64}',ids[0]):
        raise ValueError('Cannot identify validation container for cleanup: '+name)
    owned=json.loads(run(['docker','container','inspect',ids[0]],timeout=20))[0]
    if owned.get('Config',{}).get('Labels',{}).get('io.avenrail.cli-image-check')!=token:
        raise ValueError('Validation container ownership mismatch; retained: '+name)
    run(['docker','container','rm','--force',ids[0]],timeout=20)
    if run(query,timeout=20): raise ValueError('Validation container cleanup not confirmed: '+name)


def isolated_run(tag, arguments, entrypoint=None):
    token=uuid.uuid4().hex;name='avenrail-cli-check-'+token
    command=['docker','run','--name',name,'--label','io.avenrail.cli-image-check='+token,
             '--rm','--network','none','--read-only','--cap-drop','ALL',
             '--security-opt','no-new-privileges','--cpus','1','--memory','512m','--pids-limit','128',
             '--tmpfs','/tmp:rw,noexec,nosuid,size=32m']
    if entrypoint: command.extend(['--entrypoint',entrypoint])
    try:
        return run([*command,tag,*arguments],timeout=60)
    finally:
        # A timeout kills the client, not necessarily the container. Ownership-
        # checked cleanup is mandatory on success, errors and interruption.
        cleanup_owned(name,token)


def verify(tag, platform):
    config=json.loads(run(['docker','image','inspect',tag],timeout=30))[0]
    if config.get('Os')+'/'+config.get('Architecture')!=platform:
        raise ValueError('Image platform differs from requested build platform')
    if config['Config']['Entrypoint']!=ENTRY: raise ValueError('CLI entrypoint mismatch')
    isolated_run(tag,['--version'],'/usr/bin/python3')
    node_version=isolated_run(tag,['--version'],'node')
    if not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+',node_version) or int(node_version[1:].split('.')[0])<22:
        raise ValueError('CLI requires Node 22 or newer')
    isolated_run(tag,['-c','command -v git && command -v uv && command -v node'],'/bin/sh')
    help_doc=json.loads(isolated_run(tag,['--help']))
    if not isinstance(help_doc,dict) or not all(c in help_doc.get('commands',[]) for c in ('run','resume','inspect')):
        raise ValueError('CLI help protocol mismatch')
    version=json.loads(isolated_run(tag,['version'])).get('version')
    if not isinstance(version,str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?',version):
        raise ValueError('CLI version protocol mismatch')
    return version,config['Id']


def update_evidence(path, report):
    # Only used after this invocation exclusively created its evidence file.
    with tempfile.NamedTemporaryFile(mode='w',dir=path.parent,prefix='.cli-image-',delete=False) as stream:
        temporary=Path(stream.name)
        try:
            json.dump(report,stream,indent=2)
            stream.flush()
            os.fsync(stream.fileno())
            os.replace(temporary,path)
        finally:
            temporary.unlink(missing_ok=True)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--cli-checkout',type=Path,required=True)
    p.add_argument('--cli-commit',default=DEFAULT_COMMIT)
    p.add_argument('--node-image',required=True)
    p.add_argument('--uv-image',required=True)
    p.add_argument('--platform',choices=['linux/amd64','linux/arm64'],required=True)
    p.add_argument('--repository',required=True,help='Publish destination, e.g. ghcr.io/OWNER/avenrail-cli-probe')
    p.add_argument('--push',action='store_true',help='Explicitly publish after local verification, using existing Docker login')
    p.add_argument('--report',type=Path,required=True)
    a=p.parse_args()
    if a.report.exists(): raise ValueError('Report already exists; refusing to overwrite evidence')
    if not re.fullmatch(r'[a-f0-9]{40}',a.cli_commit): raise ValueError('CLI commit must be a full SHA')
    if not re.fullmatch(r'ghcr.io/[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._/-]*',a.repository):
        raise ValueError('Repository must be an explicit GHCR owner/image path')
    checkout=a.cli_checkout.resolve()
    if run(['git','-C',str(checkout),'rev-parse','HEAD'])!=a.cli_commit:
        raise ValueError('CLI checkout HEAD does not match the reviewed commit')
    tag=a.repository+':w04-'+a.cli_commit[:12]+'-'+uuid.uuid4().hex[:12]
    with tempfile.TemporaryDirectory(prefix='avenrail-cli-build-') as tmp:
        root=Path(tmp);archive=root/'source.tar';context=root/'source';context.mkdir()
        # Git archive excludes .git, local credentials and untracked working files.
        run(['git','-C',str(checkout),'archive','--format=tar','--output='+str(archive),a.cli_commit])
        with tarfile.open(archive) as tf: tf.extractall(context,filter='data')
        original=(context/'runtime/Dockerfile').read_text()
        adapted=recipe(original,a.node_image,a.uv_image)
        dockerfile=root/'Dockerfile';dockerfile.write_text(adapted)
        run(['docker','buildx','build','--load','--platform',a.platform,'--tag',tag,
             '--label','org.opencontainers.image.revision='+a.cli_commit,
             '--label','org.opencontainers.image.source=https://github.com/gwenqing/avenrail',
             '--file',str(dockerfile),str(context)],timeout=1800)
        version,image_id=verify(tag,a.platform)
        report={'cli_commit':a.cli_commit,'upstream_recipe_sha256':hashlib.sha256(original.encode()).hexdigest(),
                'adapted_recipe_sha256':hashlib.sha256(adapted.encode()).hexdigest(),
                'lockfile_sha256':hashlib.sha256((context/'package-lock.json').read_bytes()).hexdigest(),
                'node_image':a.node_image,'uv_image':a.uv_image,'platform':a.platform,
                'local_image_id':image_id,'cli_version':version,'tag':tag,
                'local_cli_verified':True,'published':False,'image_ref':None,
                'worker_sandbox_verified':False,'publish_attempted':False}
        with a.report.open('x') as stream: json.dump(report,stream,indent=2)
        if a.push:
            report.update(publish_attempted=True,published=None)
            update_evidence(a.report,report)
            run(['docker','push',tag],timeout=1800)
            refs=json.loads(run(['docker','image','inspect',tag]))[0].get('RepoDigests',[])
            matches=[ref for ref in refs if re.fullmatch(re.escape(a.repository)+DIGEST,ref)]
            if len(matches)!=1: raise ValueError('Publish returned no unique repository digest; inspect remote before retrying')
            # Pull the immutable reference and repeat checks, never output local ID as OCI digest.
            run(['docker','pull','--platform',a.platform,matches[0]],timeout=600)
            published_version,published_id=verify(matches[0],a.platform)
            if published_version!=version or published_id!=image_id: raise ValueError('Published image identity differs')
            report.update(published=True,image_ref=matches[0])
        update_evidence(a.report,report)
    print('Image evidence written; Worker Sandbox/CLI diagnostics remain required.')


if __name__=='__main__':
    try: main()
    except Exception as error:
        # Avoid dumping Docker auth files, command environments or build stderr.
        print('CLI image build blocked: '+(str(error) if isinstance(error,ValueError) else type(error).__name__))
        raise SystemExit(1)

