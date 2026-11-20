import React from 'react';
import {ArrowRight, ArrowUpRight, BookOpen, Box, Check, ChevronRight, GitBranch, GitPullRequest, Github, Layers, Plus, Terminal} from 'lucide-react';
import {Button, Empty, Tag} from './ui.jsx';
import {projectFolder, projectRepositories} from './project-files.js';

export default function ProjectOverview({project: p, db, newReq, go}) {
  const requirements = db.requirements.filter(r => r.projectId === p.id);
  const runs = db.runs.filter(r => r.projectId === p.id);
  const deliveries = db.deliveries.filter(d => d.projectId === p.id);
  const ready = p.environment.status === 'ready';
  const repositories = projectRepositories(p);
  return <div className="project-overview-v3">
    <div className="project-start"><div><span className="scope-eyebrow">01 / 项目准备</span><h2>项目是一整个工作目录，代码仓库只是其中一部分。</h2></div><Tag status={ready ? 'ready' : 'attention'}>{ready ? '可以准备执行' : '有待完成的配置'}</Tag></div>
    <div className="project-foundation">
      <button onClick={() => go(`/project/${p.id}/files`)}><FolderIcon/><span><strong>{projectFolder(p)}/</strong><small>{repositories.length} 个代码仓库 · 共享文档 · 普通项目文件</small></span><span className="foundation-status"><ArrowRight size={14}/></span></button>
      <button onClick={() => go(`/project/${p.id}/environment`)}><Box size={21}/><span><strong>运行环境</strong><small>{p.environment.name} · {p.environment.version}</small></span><Tag status={p.environment.status}/><ChevronRight size={14}/></button>
    </div>
    <div className="project-work-heading"><div><span className="scope-eyebrow">02 / 项目工作</span><h2>围绕需求推进，而不是管理零散任务。</h2><p>进入一个需求，在同一处完成资料整理、Spec 编写、工程执行与交付评审。</p></div><Button icon={Plus} variant="primary" onClick={() => newReq(p)}>新建需求</Button></div>
    <div className="requirement-map-head"><span>需求工作空间</span><span>当前依据</span><span>下一步</span></div>
    {requirements.map(r => {const active = db.runs.filter(run => run.requirementId === r.id); const ds = db.deliveries.filter(d => d.requirementId === r.id);const label = ds.some(d => d.status === 'review') ? '评审交付' : r.spec.status === 'approved' ? '准备工程执行' : r.proposals.some(x => x.status === 'pending') ? '审阅 Spec 建议' : '完善需求与 Spec';return <button className="requirement-map-row" key={r.id} onClick={() => go(`/requirement/${r.id}`)}><div className="requirement-map-name"><BookOpen size={20}/><div><span>{r.code}</span><strong>{r.title}</strong><p>{r.brief}</p></div></div><div className="requirement-map-version"><span>Spec v{r.spec.version}</span><Tag status={r.spec.status}/><small>{r.materials.length} 份资料 · {active.length} 次执行</small></div><div className="requirement-map-next"><span>{label}</span><ArrowRight size={16}/></div></button>;})}
    {!requirements.length && <Empty title="创建这个项目的第一个需求" text="只需描述目标，即可开始编写 Spec；环境准备可以并行完成。"><Button icon={Plus} onClick={() => newReq(p)}>新建需求</Button></Empty>}
    <div className="project-work-footer"><button onClick={() => go(`/project/${p.id}/requirements`)}>查看全部 {requirements.length} 个需求<ArrowRight size={14}/></button><span>每个需求保留自己的资料、Spec 版本、执行记录和交付。</span></div>
    <div className="project-related"><button onClick={() => go(`/project/${p.id}/runs`)}><Terminal size={17}/><span>本项目执行记录</span><strong>{runs.length}</strong><ArrowUpRight size={14}/></button><button onClick={() => go(`/project/${p.id}/deliveries`)}><GitPullRequest size={17}/><span>本项目交付评审</span><strong>{deliveries.length}</strong><ArrowUpRight size={14}/></button></div>
  </div>;
}

function FolderIcon(){return <Layers size={21}/>;}
