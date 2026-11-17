#!/usr/bin/env python3
"""Trusted macOS/Linux process ownership, durable launch journal and OS-held task lock.

No application code, argv, environment values or credentials are stored here.
Kernel identity: boot-session UUID + PROC_PIDUNIQIDENTIFIERINFO (Apple XNU).
"""
import ctypes
import errno
import fcntl
import json
import os
from pathlib import Path
import select
import signal
import struct
import subprocess
import sys
import time

if sys.platform == 'darwin':
    LIB = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    LIB.proc_pidinfo.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_int]
    BOOT = subprocess.check_output(['/usr/sbin/sysctl', '-n', 'kern.bootsessionuuid'], text=True).strip()
elif sys.platform == 'linux':
    BOOT = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    LIB = ctypes.CDLL(None, use_errno=True)
else:
    raise RuntimeError('Durable supervision requires Linux or macOS; on Windows use WSL2 or a Linux execution container')


def linux_stat(pid):
    try:
        raw = Path('/proc/' + str(int(pid)) + '/stat').read_text()
        fields = raw[raw.rindex(')') + 2:].split()
        return fields
    except (FileNotFoundError, ProcessLookupError):
        return None


def linux_identity(pid):
    pid = int(pid)
    fields = linux_stat(pid)
    if fields is None:
        return None
    ppid = int(fields[1])
    parent = linux_stat(ppid)
    try:
        uid = os.stat('/proc/' + str(pid)).st_uid
    except FileNotFoundError:
        return None
    # Recheck the child's birth identity after reading parent and uid metadata.
    check = linux_stat(pid)
    if check is None or check[19] != fields[19]:
        return None
    if check[1] != fields[1]:
        raise RuntimeError('Process parent changed during identity capture')
    return {'pid': pid, 'boot': BOOT, 'unique': str(pid) + ':' + fields[19],
            'parentUnique': str(ppid) + ':' + parent[19] if parent else '',
            'ppid': ppid, 'pgid': int(fields[2]), 'uid': uid, 'zombie': fields[0] in ('Z', 'X')}


def identity(pid):
    if sys.platform == 'linux':
        return linux_identity(pid)
    info = ctypes.create_string_buffer(64)
    size = LIB.proc_pidinfo(int(pid), 17, 0, info, len(info))
    if size < 40:
        if ctypes.get_errno() in (errno.ESRCH, errno.ENOENT):
            return None
        try:
            os.kill(int(pid), 0)
        except ProcessLookupError:
            return None
        raise RuntimeError('Cannot establish process identity for PID ' + str(pid))
    short = ctypes.create_string_buffer(128)
    if LIB.proc_pidinfo(int(pid), 13, 0, short, len(short)) < 64:
        return None if not size else {'pid': int(pid), 'boot': BOOT, 'unique': str(struct.unpack_from('Q', info.raw, 16)[0]), 'unknown': True}
    unique, parent = struct.unpack_from('QQ', info.raw, 16)
    _, ppid, pgid, status = struct.unpack_from('IIII', short.raw)
    uid = struct.unpack_from('I', short.raw, 36)[0]
    return {'pid': int(pid), 'boot': BOOT, 'unique': str(unique), 'parentUnique': str(parent), 'ppid': ppid, 'pgid': pgid, 'uid': uid, 'zombie': status == 5}


def alive(saved):
    if not saved or saved.get('boot') != BOOT:
        return False
    current = identity(saved['pid'])
    return bool(current and current['unique'] == saved['unique'] and not current.get('zombie'))


def processes():
    if sys.platform == 'linux':
        result = []
        for entry in Path('/proc').iterdir():
            if not entry.name.isdigit():
                continue
            try:
                row = identity(int(entry.name))
                if row and row['uid'] == os.getuid() and not row['zombie']:
                    result.append(row)
            except (PermissionError, ProcessLookupError):
                continue
        return result
    size = LIB.proc_listallpids(None, 0) + 256
    array = (ctypes.c_int * size)()
    count = LIB.proc_listallpids(array, ctypes.sizeof(array))
    result = []
    for pid in array[:count]:
        try:
            row = identity(pid)
            if row and row.get('uid') == os.getuid() and not row.get('zombie'):
                result.append(row)
        except (PermissionError, RuntimeError):
            continue  # Other users' protected processes are never candidates.
    return result


def atomic(file, value):
    file = Path(file)
    temporary = file.with_name(file.name + '.' + str(os.getpid()) + '.tmp')
    with open(temporary, 'w') as stream:
        json.dump(value, stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, file)
    fd = os.open(str(file.parent), os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def discover(record):
    known = {p['unique']: p for p in record.get('members', []) if p.get('boot') == BOOT}
    guard = record.get('guard')
    if guard and guard.get('boot') == BOOT:
        known[guard['unique']] = guard
    table = processes()
    changed = True
    while changed:
        changed = False
        for row in table:
            if row['unique'] not in known and row['parentUnique'] in known:
                known[row['unique']] = row
                changed = True
    record['members'] = list(known.values())
    remaining = {p['unique']: p for p in table if p['unique'] in known and p['pid'] != os.getpid()}
    for key, row in known.items():
        if row['pid'] != os.getpid() and key not in remaining and alive(row):
            remaining[key] = row  # A failed process-table probe is not proof of exit.
    return list(remaining.values())


def terminate(record, file=None):
    start = time.monotonic()
    while True:
        remaining = discover(record)
        if file:
            atomic(file, record)
        if not remaining:
            return True
        sig = signal.SIGTERM if time.monotonic() - start < 2 else signal.SIGKILL
        # Verify birth identity before each signal; a recycled PID is never adopted.
        for row in reversed(remaining):
            if alive(row):
                try:
                    os.kill(row['pid'], sig)
                except ProcessLookupError:
                    pass
        if time.monotonic() - start > 8:
            return False
        time.sleep(.1)


def cleanup_session(directory, progress=None):
    directory = Path(directory)
    owner_file = directory / 'session.json'
    session = json.loads(owner_file.read_text())
    resources = []
    files = sorted((directory / 'resources').glob('*.json'))
    session.update(status='CLEANING', cleanupStartedAt=time.time())
    atomic(owner_file, session)
    if progress:
        progress(0, len(files))
    last_progress = time.monotonic()
    for file in files:
        record = json.loads(file.read_text())
        if record.get('owner') != session['owner']:
            raise RuntimeError('Process ownership journal mismatch')
        # A reserved launch cannot run after its owner dies: the guard publishes
        # its identity first, then checks the owner, then releases its stopped child.
        # A terminal guard already discovered and stopped its descendants. Recheck
        # birth identities, but do not scan the entire host for every old command.
        terminal = record.get('status') == 'STOPPED' and record.get('stopConfirmed') is True
        identities = [*record.get('members', []), record.get('guard')]
        if terminal and not any(alive(saved) for saved in identities):
            confirmed = True
        elif record.get('guard') or record.get('members'):
            confirmed = terminate(record)
        else:
            confirmed = True
        record.update(status='STOPPED' if confirmed else 'STOP_UNCONFIRMED', stopConfirmed=confirmed, recoveredAt=time.time())
        atomic(file, record)
        resources.append({'resource': file.name, 'stopConfirmed': confirmed})
        if progress and (time.monotonic() - last_progress >= 1 or len(resources) == len(files)):
            progress(len(resources), len(files))
            last_progress = time.monotonic()
    session.update(status='STOPPED' if all(r['stopConfirmed'] for r in resources) else 'STOP_UNCONFIRMED', resources=resources, endedAt=time.time())
    atomic(owner_file, session)
    return session


def guard(file, browser=False):
    if sys.platform == 'linux':
        # Adopt orphaned descendants, including children that create a new session.
        if LIB.prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
            raise OSError(ctypes.get_errno(), 'Cannot establish Linux child subreaper')
    record = json.loads(Path(file).read_text())
    record.update(guard=identity(os.getpid()), status='REGISTERED', members=[])
    if os.getpgrp() != os.getpid():
        raise RuntimeError('Process guard must lead its own process group')
    atomic(file, record)
    stopping = [False]
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stopping.__setitem__(0, True))
    if browser:
        env = {k: v for k, v in os.environ.items() if not k.startswith('AVENRAIL_GUARD_')}
        config = {'executable': os.environ['AVENRAIL_GUARD_EXECUTABLE'], 'argv': sys.argv[1:], 'cwd': os.getcwd(), 'env': env}
    else:
        # Only the trusted parent supplies launch data, over a private pipe.
        reader = os.fdopen(os.dup(3), 'r')
        config = json.loads(reader.readline())
        reader.close()
    if not alive(record['owner']) or stopping[0]:
        record.update(status='STOPPED', stopConfirmed=True, reason='Owner disappeared before launch')
        atomic(file, record)
        return 125
    # Node/libuv exposes child stdio as Unix socketpairs on Linux. Codex
    # Bubblewrap reliably forwards ordinary kernel pipes, but the socket-backed
    # stdin/stdout path can stall across its nested sandbox. Bridge all three
    # streams through anonymous pipes while the trusted supervisor retains
    # ownership, cancellation and descendant cleanup.
    if not browser:
        stdin_read, stdin_write = os.pipe()
        stdout_read, stdout_write = os.pipe()
        stderr_read, stderr_write = os.pipe()
    else:
        stdin_read = stdin_write = stdout_read = stdout_write = stderr_read = stderr_write = None
    child = os.fork()
    if child == 0:
        try:
            signal.signal(signal.SIGINT, signal.SIG_DFL)
            signal.signal(signal.SIGTERM, signal.SIG_DFL)
            if not browser:
                os.dup2(stdin_read, 0)
                os.dup2(stdout_write, 1)
                os.dup2(stderr_write, 2)
            os.kill(os.getpid(), signal.SIGSTOP)
            os.chdir(config['cwd'])
            os.closerange(5 if browser else 3, 65536)
            os.execvpe(config['executable'], [config['executable'], *config['argv']], config.get('env', os.environ))
        except BaseException:
            os._exit(127)
    if not browser:
        os.close(stdin_read)
        os.close(stdout_write)
        os.close(stderr_write)
    os.waitpid(child, os.WUNTRACED)
    record['members'] = [identity(child)]
    record['status'] = 'RUNNING'
    atomic(file, record)  # Durable identity BEFORE application code can execute.
    if alive(record['owner']) and not stopping[0]:
        os.kill(child, signal.SIGCONT)
    else:
        stopping[0] = True
    exit_code = 125
    try:
        while not stopping[0] and alive(record['owner']):
            ended, status = os.waitpid(child, os.WNOHANG)
            if ended:
                exit_code = os.waitstatus_to_exitcode(status)
                break
            before = len(record['members'])
            discover(record)
            if len(record['members']) != before:
                atomic(file, record)
            if not browser:
                readers = [3]
                if stdin_write is not None:
                    readers.append(0)
                if stdout_read is not None:
                    readers.append(stdout_read)
                if stderr_read is not None:
                    readers.append(stderr_read)
                ready, _, _ = select.select(readers, [], [], .1)
                if 0 in ready and stdin_write is not None:
                    data = os.read(0, 65536)
                    if data:
                        offset = 0
                        try:
                            while offset < len(data):
                                offset += os.write(stdin_write, data[offset:])
                        except BrokenPipeError:
                            os.close(stdin_write)
                            stdin_write = None
                    else:
                        os.close(stdin_write)
                        stdin_write = None
                for source, target in ((stdout_read, 1), (stderr_read, 2)):
                    if source is None or source not in ready:
                        continue
                    data = os.read(source, 65536)
                    if data:
                        offset = 0
                        try:
                            while offset < len(data):
                                offset += os.write(target, data[offset:])
                        except BrokenPipeError:
                            stopping[0] = True
                    else:
                        os.close(source)
                        if source == stdout_read:
                            stdout_read = None
                        else:
                            stderr_read = None
                if 3 in ready and not os.read(3, 4096):
                    stopping[0] = True
            elif browser:
                time.sleep(.1)
    finally:
        for fd in (stdin_write, stdout_read, stderr_read):
            if fd is not None:
                os.close(fd)
        record['reason'] = 'owner-or-channel-lost' if not alive(record['owner']) else 'command-finished-or-stopped'
        confirmed = terminate(record, file)
        try:
            os.waitpid(child, os.WNOHANG)
        except ChildProcessError:
            pass
        record.update(status='STOPPED' if confirmed else 'STOP_UNCONFIRMED', stopConfirmed=confirmed, endedAt=time.time())
        atomic(file, record)
    return exit_code if exit_code >= 0 else 128 - exit_code


def lease(data, run_id, owner_pid, token):
    data = Path(data)
    data.mkdir(parents=True, exist_ok=True)
    file = data / 'active.lock'
    if file.is_symlink():
        raise RuntimeError('Task lock may not be a symbolic link')
    stream = open(file, 'a+')
    until = time.monotonic() + 15
    while True:
        try:
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            stream.seek(0)
            previous = json.loads(stream.read() or '{}')
            if not previous.get('owner') or alive(previous['owner']) or time.monotonic() >= until:
                raise RuntimeError('EEXIST: another task still owns the execution lock')
            time.sleep(.1)
    inode = os.fstat(stream.fileno())
    stream.seek(0)
    previous = json.loads(stream.read() or '{}')
    if previous.get('owner') and previous.get('status') == 'RUNNING' and alive(previous['owner']):
        raise RuntimeError('EEXIST: live task owner; refusing a second writer')
    if previous and not previous.get('session'):
        raise RuntimeError('Legacy lock lacks process ownership evidence; retain it for inspection')
    if previous.get('session') and (Path(previous['session']).parent != data / 'runs' / previous.get('runId', '') / 'process-sessions' or Path(previous.get('runId', '')).name != previous.get('runId')):
        raise RuntimeError('Invalid saved execution session path')
    def progress(completed, total):
        print(json.dumps({'cleanupProgress': {'completed': completed, 'total': total}}), flush=True)

    recovered = cleanup_session(previous['session'], progress) if previous.get('session') else None
    if recovered and recovered['status'] != 'STOPPED':
        raise RuntimeError('STOP_UNCONFIRMED: previous execution resources remain active')
    owner = identity(int(owner_pid))
    if not owner or not alive(owner):
        raise RuntimeError('Task owner exited before acquiring its lock')
    directory = data / 'runs' / run_id / 'process-sessions' / token
    (directory / 'resources').mkdir(parents=True)
    current = directory
    while current != data.parent:
        fd = os.open(str(current), os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        current = current.parent
    session = {'owner': owner, 'supervisor': identity(os.getpid()), 'token': token, 'status': 'RUNNING', 'startedAt': time.time()}
    atomic(directory / 'session.json', session)
    metadata = dict(session, session=str(directory), runId=run_id, pid=owner['pid'])

    def write_lock():
        current = os.stat(file)
        if current.st_ino != inode.st_ino or current.st_dev != inode.st_dev:
            raise RuntimeError('Writer lock identity changed; refusing another lock')
        stream.seek(0)
        stream.truncate()
        json.dump(metadata, stream)
        stream.flush()
        os.fsync(stream.fileno())

    write_lock()
    print(json.dumps({'ready': True, 'file': str(file), 'scope': {'directory': str(directory), 'owner': owner, 'token': token}, 'recovered': recovered}), flush=True)
    try:
        while alive(owner):
            if select.select([sys.stdin], [], [], .2)[0]:
                if sys.stdin.readline().strip() in ('', 'release'):
                    break
    finally:
        result = cleanup_session(directory)
        metadata['status'] = result['status']
        write_lock()
        print(json.dumps({'released': True, 'stopConfirmed': result['status'] == 'STOPPED'}), flush=True)
    return 0 if result['status'] == 'STOPPED' else 3


if __name__ == '__main__':
    try:
        if os.environ.get('AVENRAIL_GUARD_RECORD'):
            code = guard(os.environ['AVENRAIL_GUARD_RECORD'], browser=True)
        elif sys.argv[1] == 'run':
            code = guard(sys.argv[2])
        elif sys.argv[1] == 'lease':
            code = lease(*sys.argv[2:])
        elif sys.argv[1] == 'identity':
            print(json.dumps(identity(int(sys.argv[2]))))
            code = 0
        else:
            raise RuntimeError('Unknown supervision operation')
        sys.exit(code)
    except Exception as error:
        print('Process supervision: ' + str(error), file=sys.stderr, flush=True)
        sys.exit(3)
