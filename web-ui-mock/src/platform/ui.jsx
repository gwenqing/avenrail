import React, {useEffect, useRef} from 'react';
import {X, ArrowUpRight, FolderOpen, Check, Circle, AlertCircle, Loader2} from 'lucide-react';

export function Button({children, icon: Icon, variant = 'secondary', className = '', ...props}) {
  return <button type="button" className={`button ${variant} ${className}`} {...props}>{Icon && <Icon size={15}/>} {children}</button>;
}
export function IconButton({icon: Icon, label, className = '', ...props}) {return <button type="button" className={`icon-button ${className}`} title={label} aria-label={label} {...props}><Icon size={17}/></button>;}
const statuses = {draft: ['草稿', 'neutral'], approved: ['已确认', 'green'], ready: ['环境就绪', 'green'], attention: ['需处理', 'amber'], blocked: ['受阻', 'amber'], queued: ['排队中', 'neutral'], running: ['执行中', 'blue'], review: ['待评审', 'violet'], accepted: ['已接受', 'green'], cancelled: ['已取消', 'neutral'], stopped: ['已停止', 'neutral'], stop_requested: ['停止待确认', 'amber'], pass: ['通过', 'green'], fail: ['失败', 'red'], pending: ['待处理', 'amber'], unparsed: ['未解析', 'neutral']};
export function Tag({status, children, tone = 'neutral', dot = true}) {const s = statuses[status]; return <span className={`tag ${s?.[1] || tone}`}>{dot && <span className="tag-dot"/>}{children || s?.[0] || status}</span>;}
export function ProjectIcon({project, small = false}) {return <span className={`project-icon ${project?.color || 'forest'} ${small ? 'small' : ''}`}>{project?.initials || project?.name?.slice(0, 2) || <FolderOpen size={18}/>}</span>;}
export function Empty({title, text, children}) {return <div className="empty"><FolderOpen size={27}/><h3>{title}</h3><p>{text}</p>{children}</div>;}
export function SectionHead({eyebrow, title, description, children}) {return <div className="page-heading"><div>{eyebrow && <div className="eyebrow">{eyebrow}</div>}<h1>{title}</h1>{description && <p>{description}</p>}</div><div className="heading-actions">{children}</div></div>;}
export function Modal({title, subtitle, children, close, wide = false}) {
  const ref = useRef(null);
  useEffect(() => {const el = ref.current; el.showModal(); return () => {if (el.open) el.close();};}, []);
  return <dialog ref={ref} className={`dialog ${wide ? 'wide' : ''}`} onCancel={e => {e.preventDefault(); close();}} onClick={e => {if (e.target === ref.current) close();}} aria-label={title}><div className="dialog-head"><div><div className="eyebrow">AVENRAIL PLATFORM</div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><IconButton icon={X} label="关闭弹窗" onClick={close}/></div>{children}</dialog>;
}
export function Download({name, value, children = '下载'}) {return <Button icon={ArrowUpRight} onClick={() => {const url = URL.createObjectURL(new Blob([typeof value === 'string' ? value : JSON.stringify(value, null, 2)], {type: 'text/plain;charset=utf-8'})); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);}}>{children}</Button>;}
export function Callout({children, tone = ''}) {return <div className={`callout ${tone}`}><AlertCircle size={16}/><div>{children}</div></div>;}
export function CheckRow({checked, children}) {return <div className="check-row">{checked ? <Check size={15}/> : <Circle size={15}/>}<span>{children}</span></div>;}
export function Tabs({items, active, change}) {return <div className="tabs" role="tablist">{items.map(([key, name, Icon]) => <button type="button" role="tab" aria-selected={active === key} key={key} onClick={() => change(key)}>{Icon && <Icon size={15}/>} {name}</button>)}</div>;}
