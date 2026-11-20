import {loadReview} from '../delivery/review-bundle.js';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { currentCoverageReview } from '../acceptance/coverage.js';

function html(value: unknown) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';
  return text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}

/** Export the compact pages next to the requested HTML, without expanding observation shards. */
async function exportPortablePages(delivery:string, output:string) {
  const source=await fs.realpath(delivery);
  const parent=await fs.realpath(path.dirname(path.resolve(output)));
  if(parent===source || parent.startsWith(source+path.sep))throw Error('Export outside the original delivery directory');
  const file=path.join(parent,path.basename(output));
  const assets=path.basename(file)+'.assets';
  const directory=path.join(parent,assets);
  const temporary=path.join(parent,'.avenrail-report-'+randomUUID());
  await loadReview(source);
  const index=await fs.readFile(path.join(source,'review.html'),'utf8');
  await fs.mkdir(directory,{mode:0o700});
  try {
    const assetsRoot=path.join(source,'review');
    for(const name of await fs.readdir(assetsRoot)){
      await fs.cp(path.join(assetsRoot,name),path.join(directory,name),{recursive:true,errorOnExist:true,force:false});
    }
    await fs.writeFile(temporary,index.replaceAll('href="review/','href="'+encodeURIComponent(assets)+'/'),{flag:'wx',mode:0o600});
    await fs.link(temporary,file);
  } catch(error){
    await fs.rm(directory,{recursive:true,force:true});
    throw error;
  } finally {await fs.rm(temporary,{force:true});}
  return file;
}

export async function exportAcceptanceReport(root: string, state: any, output: string) {
  if (!output.toLowerCase().endsWith('.html')) throw Error('--report requires a new .html file');
  const current = state.verification;
  const bound = current?.verificationId && current.verificationId === state.verificationId &&
    current.candidateId === state.candidateId && current.contractDigest === state.acceptanceContract?.digest;
  let review = currentCoverageReview(state)?.review;
  let latest = bound ? current : null;
  if (state.status === 'SUCCESS' && state.mode === 'next') {
    const expected = path.join(root,'delivery-' + state.verificationId);
    if (state.delivery !== expected || !bound) throw Error('Delivery binding mismatch');
    const report = JSON.parse(await fs.readFile(path.join(expected,'report.json'),'utf8'));
    if(report.format==='avenrail-review-v1'){
      if(report.candidateId!==state.candidateId || report.verificationId!==state.verificationId)throw Error('Delivery report binding mismatch');
      return {runId:path.basename(root),status:state.status,report:await exportPortablePages(expected,output)};
    }
    if (report.candidateId !== state.candidateId || report.verification?.verificationId !== state.verificationId ||
        report.verification.candidateId !== state.candidateId || report.verification.contractDigest !== current.contractDigest ||
        report.verification.planDigest !== current.planDigest || report.acceptanceContract?.digest !== current.contractDigest)
      throw Error('Delivery report does not match this verification');
    latest = report.verification;
    review = report.coverage;
  }
  const runs = new Map<string,any>();
  for (const action of state.history ?? []) {
    const v = action.result;
    if (v?.verificationId && Array.isArray(v.observations)) runs.set(v.verificationId,v);
  }
  if (latest) runs.set(latest.verificationId,latest);
  const sections = (state.acceptanceContract?.requirements ?? []).map((req:any) => {
    const row = review?.requirements?.find((item:any) => item.requirementId === req.id);
    const checks = [];
    for (const v of runs.values()) {
      for (const obs of v.observations ?? []) {
        if (!obs.requirementIds?.includes(req.id)) continue;
        checks.push('<details><summary>' + [v === latest ? '当前验收' : '历史验收', v.candidateId, v.verificationId, obs.check, obs.status].map(html).join(' · ') +
          '</summary><pre>' + html({assertion:obs.assertion, expected:obs.expected, actual:obs.actual ?? obs.exit ?? obs.review, steps:obs.observations,
            error:obs.error, blockedBy:obs.blockedBy, failureKind:obs.failureKind,
            report:path.join(root,'verifications',v.verificationId,'report.json'), rawRef:obs.rawRef, stdoutFile:obs.stdoutFile, stderrFile:obs.stderrFile}) + '</pre></details>');
      }
    }
    return '<section><h2>'+html(req.id)+' · '+html(req.text)+'</h2><blockquote>'+html(req.sourceQuote)+'</blockquote><p>覆盖审查　'+
      html(row?.verdict ?? '未验证')+'　'+html(row?.limitation)+'</p>'+
      (row?.evidencePaths?.length ? '<pre>'+html(row.evidencePaths)+'</pre>' : '')+checks.join('')+'</section>';
  });
  const document = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Avenrail 验收报告</title><style>body{font:16px/1.6 system-ui;max-width:60rem;margin:3rem auto;padding:0 1rem;color:#20252b}section{border-top:1px solid #bbb}pre,summary{white-space:pre-wrap;overflow-wrap:anywhere}summary{cursor:pointer}</style><main><h1>验收报告</h1><p>任务 '+html(path.basename(root))+' · '+html(state.status)+'</p><p>当前候选　'+html(state.candidateId ?? '尚未生成')+'</p>'+
    sections.join('')+(sections.length ? '' : '<p>没有登记的逐项需求。</p>')+
    (review?.unverified?.length ? '<h2>未验证范围</h2><pre>'+html(review.unverified)+'</pre>' : '')+'</main></html>';
  const file = path.resolve(output);
  const temp = path.join(path.dirname(file),'.avenrail-report-'+randomUUID());
  await fs.writeFile(temp, document, {flag:'wx',mode:0o600});
  try { await fs.link(temp,file); } finally { await fs.unlink(temp); }
  return {runId:path.basename(root), status:state.status, report:file};
}
