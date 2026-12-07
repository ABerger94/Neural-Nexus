import { useEffect, useState } from "react";
import type { Graph, Memory } from "../types";
import { typeColor } from "../types";
export default function MemoryDrawer({ memory, memories, graph, onClose, onSave, onDelete, onConnect }: {
  memory: Memory | null; memories: Memory[]; graph: Graph; onClose: () => void;
  onSave: (id:string, title:string, content:string) => Promise<void>; onDelete: (id:string) => Promise<void>;
  onConnect: (sourceId:string,targetId:string,label:string) => Promise<void>;
}) {
  const [editing,setEditing]=useState(false),[title,setTitle]=useState(""),[content,setContent]=useState("");
  const [search,setSearch]=useState(""),[target,setTarget]=useState<Memory|null>(null),[label,setLabel]=useState("related to"),[saving,setSaving]=useState(false);
  useEffect(()=>{setEditing(false);setTitle(memory?.title??"");setContent(memory?.content??"");setSearch("");setTarget(null);setLabel("related to");},[memory?.id]);
  useEffect(()=>{if(!memory)return;const onKey=(e:KeyboardEvent)=>{if(e.key==="Escape")onClose();};window.addEventListener("keydown",onKey);return()=>window.removeEventListener("keydown",onKey);},[memory,onClose]);
  if(!memory)return null;
  const existing=new Set(graph.edges.flatMap(e=>[[e.source,e.target].join(":"),[e.target,e.source].join(":")]));
  const matches=memories.filter(m=>m.id!==memory.id&&!existing.has([memory.id,m.id].join(":"))&&m.title.toLowerCase().includes(search.toLowerCase())).slice(0,6);
  return <div className="drawer-layer" onMouseDown={onClose}>
    <aside className="memory-drawer" onMouseDown={e=>e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Memory details">
      <header className="drawer-header"><div><span className="eyebrow">MEMORY DETAIL</span><p>{memory.source || "Unknown source"}</p></div><button className="icon-button" onClick={onClose} aria-label="Close details">×</button></header>
      {editing ? <div className="drawer-content"><label className="form-field">TITLE<input value={title} onChange={e=>setTitle(e.target.value)} /></label><label className="form-field">CONTENT<textarea rows={12} value={content} onChange={e=>setContent(e.target.value)} /></label><div className="drawer-actions"><button className="button-primary" disabled={saving||!title.trim()||!content.trim()} onClick={async()=>{setSaving(true);try{await onSave(memory.id,title,content);setEditing(false);}finally{setSaving(false);}}}>{saving?"Saving…":"Save changes"}</button><button className="button-quiet" onClick={()=>setEditing(false)}>Cancel</button></div></div> :
      <div className="drawer-content"><div className="drawer-type" style={{color:typeColor(memory.type)}}>{memory.type.toUpperCase()} <span>·</span> {memory.status}</div><h2>{memory.title}</h2><p className="drawer-body">{memory.content}</p><div className="tag-row">{memory.tags.map(t=><span className="tag" key={t}>{t}</span>)}</div>
        <div className="detail-facts"><div><small>AGENT</small><b>{memory.agentId || "local"}</b></div><div><small>CONFIDENCE</small><b>{memory.confidence == null ? "Not scored" : `${Math.round(memory.confidence*100)}%`}</b></div><div><small>UPDATED</small><b>{memory.updatedAt ? new Date(memory.updatedAt).toLocaleString() : "Unknown"}</b></div></div>
        <section className="connect-section"><span className="eyebrow">EXPLORE CONNECTIONS</span><div className="connect-search"><input value={search} onChange={e=>{setSearch(e.target.value);setTarget(null);}} placeholder="Find another memory…" />{matches.length>0&&search&&!target&&<div className="connect-menu">{matches.map(m=><button key={m.id} onClick={()=>setTarget(m)}>{m.title}</button>)}</div>}</div>{target&&<div className="connect-confirm"><p>Connect to <b>{target.title}</b></p><input value={label} onChange={e=>setLabel(e.target.value)} aria-label="Relationship label"/><button className="button-primary" onClick={async()=>{await onConnect(memory.id,target.id,label);setTarget(null);setSearch("");}}>Create connection</button></div>}</section>
        <div className="drawer-actions"><button className="button-primary" onClick={()=>setEditing(true)}>Edit memory</button><button className="button-danger" onClick={()=>void onDelete(memory.id)}>Delete</button></div>
      </div>}
    </aside>
  </div>;
}
