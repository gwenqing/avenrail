import React, {useMemo,useState} from 'react';
import {Activity, ArrowRight, CheckCircle2, CircleAlert, Clock3, Container, Cpu, FileCheck2, FileCode2, GitBranch, HardDrive, Layers3, ListFilter, PauseCircle, PlayCircle, RotateCcw, Search, ShieldCheck, Terminal, XCircle} from 'lucide-react';
import './platform-workspace.css';

// Independent product prototype: no real Docker, model, file writes or network calls.
const workers = [
 {id:'worker-mac-01',label:'Mac mini · 本地',runtime:'Docker / Linux ARM64',status:'ready',cpu:'4 / 6 vCPU',memory:'5.1 / 8 GB',image:'avenrail:0.2.0-dev.3',last:'刚刚'},
 {id:'worker-linux-02',label:'Linux · 远程节点',runtime:'containerd / AMD64',status:'offline',cpu:'—',memory:'—',image:'avenrail:0.2.0-dev.3',last:'12 分钟前'}
];
const images=[
 {tag:'avenrail:0.2.0-dev.3',arch:'linux/arm64',state:'待容器验证',note:'本地源码最新版本；仓库还未证明镜像构建通过'},
 {tag:'avenrail:0.2.0-dev.2',arch:'linux/amd64',state:'演示历史版本',note:'仅为原型展示，不代表已发布镜像'}
];
const eventExamples={
 running:[
 {time:'14:07',role:'Controller',message:'决定检查 CSV 导出与空结果提示',kind:'decision'},
 {time:'14:08',role:'Executor',message:'补充中文编码修复并产出候选版本',kind:'work'},
 {time:'14:09',role:'Verifier',message:'执行浏览器交互检查，等待下载结果',kind:'verify'}
 ],
 attention:[
 {time:'13:36',role:'Supervisor',message:'确认任务预算耗尽，保留现有检查点',kind:'warning'},
 {time:'13:37',role:'Runtime',message:'写入当前任务状态，等待恢复指令',kind:'work'}
 ],
 success:[
 {time:'10:38',role:'Verifier',message:'独立检查已通过，证据关联当前候选',kind:'verify'},
 {time:'10:42',role:'Runtime',message:'确认交付文件和检查版本一致',kind:'work'}
 ]
};
function Status({children,tone='normal'}){return <span className={'platform-pill '+tone}>{children}</span>}
function SectionTitle({title,subtitle,action}){return <div className="platform-heading"><div><h1>{title}</h1><p>{subtitle}</p></div>{action}</div>}
function Metric({label,value,note}){return <article className="platform-metric"><span>{label}</span><strong>{value}</strong><small>{note}</small></article>}
const shortStatus={running:'进行中',queued:'排队中',success:'已交付',attention:'待处理',stopped:'已停止'};
export default function PlatformWorkspace({tasks,onOpenTask,onStartTask}){
 const [tab,setTab]=useState('workspace');
 const [taskId,setTaskId]=useState('');
 const [eventFilter,setEventFilter]=useState('all');
 const [showRaw,setShowRaw]=useState(false);
 const [workerFilter,setWorkerFilter]=useState('all');
 const [reviewTab,setReviewTab]=useState('requirements');
 const selected=tasks.find(t=>t.id===taskId)||tasks.find(t=>t.status==='running')||tasks[0];
 const progress=selected?.checks?.filter(c=>c[1]==='passed').length||0;
 const events=eventExamples[selected?.status]||[{time:'最近',role:'Runtime',message:selected?.events?.at(-1)||'尚未开始执行',kind:'work'}];
 const filteredEvents=eventFilter==='all'?events:events.filter(e=>e.role.toLowerCase()===eventFilter);
 const workerRows=workers.filter(w=>workerFilter==='all'||w.status===workerFilter);
 const totals=useMemo(()=>({running:tasks.filter(t=>t.status==='running').length,queued:tasks.filter(t=>t.status==='queued').length,attention:tasks.filter(t=>t.status==='attention').length,done:tasks.filter(t=>t.status==='success').length}),[tasks]);
 return <div className="platform-page">
  <div className="platform-eyebrow"><Activity size={14}/> Avenrail Platform / 交互原型 <Status>Mock · 不连接真实容器</Status></div>
  <SectionTitle title="执行中心" subtitle="从任务推进到运行环境，再到独立验收与交付；所有状态均为产品交互示意。" action={<button className="primary" onClick={onStartTask}>新建开发任务 <ArrowRight size={15}/></button>}/>
  <div className="platform-metrics"><Metric label="正在执行" value={totals.running} note="CLI Worker 任务"/><Metric label="排队等待" value={totals.queued} note="调度尚未开始"/><Metric label="待你处理" value={totals.attention} note="预算 / 环境 / 业务确认"/><Metric label="已交付" value={totals.done} note="可查看验收成果"/></div>
  <div className="platform-tabs" role="tablist" aria-label="执行中心栏目">
   {[['workspace','任务工作区',Layers3],['runtime','运行环境',Container],['review','交付评审',FileCheck2]].map(([id,label,I])=><button key={id} role="tab" aria-selected={tab===id} className={tab===id?'active':''} onClick={()=>setTab(id)}><I size={16}/>{label}</button>)}
  </div>
  {tab==='workspace'&&<div className="platform-columns">
    <aside className="platform-card platform-task-list"><div className="platform-card-head"><div><strong>任务列表</strong><small>选择任务查看完整执行上下文</small></div><ListFilter size={16}/></div><div className="platform-task-rows">{tasks.map(t=><button key={t.id} className={'platform-task-item '+(selected?.id===t.id?'selected':'')} onClick={()=>{setTaskId(t.id);setEventFilter('all');setShowRaw(false)}}><span className="platform-task-name">{t.title}<small>{t.id} · {t.project}</small></span><Status tone={t.status==='success'?'good':t.status==='attention'?'warning':'normal'}>{shortStatus[t.status]||t.status}</Status></button>)}</div></aside>
    <div className="platform-detail">
      {selected?<><section className="platform-card"><div className="platform-task-header"><div><span className="platform-muted">任务工作区 / {selected.id}</span><h2>{selected.title}</h2><p>{selected.description}</p></div><Status tone={selected.status==='attention'?'warning':selected.status==='success'?'good':'normal'}>{shortStatus[selected.status]||selected.status}</Status></div><div className="platform-meta"><span><GitBranch size={13}/>{selected.project}</span><span><Cpu size={13}/>{selected.model}</span><span><Clock3 size={13}/>{selected.budget==='unlimited'?'不限时':selected.budget+' 分钟'}</span><span><ShieldCheck size={13}/>{selected.supervision?'监督已开启':'无监督'}</span></div><div className="platform-action-row"><button className="secondary" onClick={()=>onOpenTask(selected)}>打开任务详情 <ArrowRight size={14}/></button>{selected.status==='attention'&&<span className="platform-helper">当前任务需要用户处理，操作请在任务详情完成。</span>}</div></section>
      <section className="platform-card"><div className="platform-card-head"><div><strong>自主执行轨迹</strong><small>关键决策与真实状态的目标展示形式（当前为示例事件）</small></div><Status>事件样例</Status></div><div className="platform-filter">{[['all','全部'],['controller','Controller'],['executor','Executor'],['verifier','Verifier'],['supervisor','Supervisor']].map(([v,label])=><button aria-pressed={eventFilter===v} key={v} className={eventFilter===v?'active':''} onClick={()=>setEventFilter(v)}>{label}</button>)}</div><div className="platform-event-list">{filteredEvents.length?filteredEvents.map((e,i)=><div key={i} className="platform-event"><span className="platform-event-time">{e.time}</span><span className={'platform-event-dot '+e.kind}/><div><b>{e.role}</b><p>{e.message}</p></div></div>):<p className="platform-empty">当前筛选没有事件。正式接入将通过服务端事件流加载。</p>}</div><button className="platform-inline" onClick={()=>setShowRaw(v=>!v)}><Terminal size={14}/>{showRaw?'收起结构化事件示例':'查看结构化事件示例'}</button>{showRaw&&<pre className="platform-json">{JSON.stringify({runId:selected.id,status:selected.status,events:filteredEvents},null,2)}</pre>}</section>
      <section className="platform-card"><div className="platform-card-head"><div><strong>验收覆盖</strong><small>从原始要求映射到可追溯检查；示意状态不等于真实 PASS</small></div><b>{progress} / {selected.checks.length}</b></div><div className="platform-checks">{selected.checks.map(([name,state],i)=><div key={i}><span>{state==='passed'?<CheckCircle2 size={16}/>:state==='running'?<Activity size={16}/>:<Clock3 size={16}/>} {name}</span><Status tone={state==='passed'?'good':'normal'}>{state==='passed'?'示例通过':state==='running'?'模拟检查中':'未检查'}</Status></div>)}</div></section></>:<div className="platform-card platform-empty">暂无任务。请先新建一条演示任务。</div>}
    </div></div>}
  {tab==='runtime'&&<div className="platform-runtime">
   <section className="platform-card"><div className="platform-card-head"><div><strong>执行节点</strong><small>每个任务独立运行一个 Avenrail CLI 容器。节点及资源数据均为模拟。</small></div><span className="platform-muted">Worker inventory</span></div><div className="platform-filter">{[['all','全部节点'],['ready','可调度'],['offline','离线']].map(([v,label])=><button key={v} className={workerFilter===v?'active':''} aria-pressed={workerFilter===v} onClick={()=>setWorkerFilter(v)}>{label}</button>)}</div><div className="platform-worker-grid">{workerRows.map(w=><article key={w.id} className="platform-worker"><div className="platform-worker-top"><span className="platform-worker-icon"><Container size={21}/></span><Status tone={w.status==='ready'?'good':'warning'}>{w.status==='ready'?'模拟可调度':'模拟离线'}</Status></div><h3>{w.label}</h3><p>{w.id} · {w.runtime}</p><div className="platform-worker-stats"><span><Cpu size={14}/> {w.cpu}</span><span><HardDrive size={14}/> {w.memory}</span></div><small>默认镜像：{w.image}</small></article>)}</div></section>
   <section className="platform-card"><div className="platform-card-head"><div><strong>执行镜像</strong><small>版本、架构、镜像构建验证与部署准备度</small></div><Status tone="warning">未连接 Registry</Status></div><div className="platform-image-list">{images.map(v=><div key={v.tag}><div><strong>{v.tag}</strong><small>{v.arch} · {v.note}</small></div><Status tone="warning">{v.state}</Status></div>)}</div><div className="platform-note"><CircleAlert size={16}/> 最新仓库的 Dockerfile 已存在，但容器构建与真实 CLI 运行仍需单独验收。原型不提供虚假的「部署成功」操作。</div></section>
   <section className="platform-card"><strong>容器生命周期设计</strong><div className="platform-lifecycle">{[['01','创建','镜像、任务输入、授权与资源'],['02','执行','启动 CLI，收集 stderr 和 stdout'],['03','恢复','保留 Run ID 和持久化数据目录'],['04','交付','核对证据、产物并清理资源']].map(([n,t,d])=><div key={n}><span>{n}</span><b>{t}</b><small>{d}</small></div>)}</div></section>
  </div>}
  {tab==='review'&&<div className="platform-runtime"><section className="platform-card"><div className="platform-card-head"><div><strong>交付验收台</strong><small>在采用代码之前，核对任务要求、检查证据和项目基线。</small></div><Status>示例交付</Status></div><div className="platform-review-tabs">{[['requirements','需求覆盖'],['files','交付文件'],['baseline','项目基线']].map(([v,l])=><button key={v} className={reviewTab===v?'active':''} onClick={()=>setReviewTab(v)}>{l}</button>)}</div>{reviewTab==='requirements'?<div className="platform-review-content"><h3>独立验收与证据</h3><p>展示逐条需求的检查结果、证据来源、检查器类型与对应候选版本。真正的 PASS 只能由 CLI 的实际检查结果提供。</p><div className="platform-checks">{(selected?.checks||[]).map(([n,s],i)=><div key={i}><span><FileCheck2 size={15}/>{n}</span><Status tone={s==='passed'?'good':'normal'}>{s==='passed'?'示例通过':'待验证'}</Status></div>)}</div></div>:reviewTab==='files'?<div className="platform-review-content"><h3>交付清单</h3><p>将交付包、变更补丁、运行说明和验收报告关联到不可变候选版本。下方仅展示文件名称，不提供伪造下载。</p><div className="platform-files">{(selected?.files||[]).map(name=><span key={name}><FileCode2 size={15}/>{name}</span>)}</div></div>:<div className="platform-review-content"><h3>安全采用与后续迭代</h3><p>对已有项目校验基线 Commit、工作区未提交改动和差异冲突。只有全部符合采用条件，才允许受控应用补丁。</p><div className="platform-note"><ShieldCheck size={16}/> Mock 不访问真实 Git 仓库，也不会修改你的本地文件。采用入口保留在现有任务详情中。</div></div>}<div className="platform-action-row"><button className="secondary" onClick={()=>selected&&onOpenTask(selected)}>查看任务与交付详情 <ArrowRight size={15}/></button></div></section></div>}
 </div>;
}
