import { db } from "./db.js";

type EmbeddingResponse={data?:{embedding:number[]}[]};
const base=()=> (process.env.AI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/$/,"");
const headers=()=>({ "Content-Type":"application/json", Authorization:`Bearer ${process.env.AI_API_KEY ?? ""}` });
export function aiConfigured(){return Boolean(process.env.AI_API_KEY && process.env.EMBEDDING_MODEL);}
export async function embedTexts(input:string[]):Promise<number[][]>{
 if(!aiConfigured()) throw new Error("Embeddings are not configured. Set AI_API_KEY and EMBEDDING_MODEL.");
 const response=await fetch(`${base()}/embeddings`,{method:"POST",headers:headers(),body:JSON.stringify({model:process.env.EMBEDDING_MODEL,input})});
 if(!response.ok) throw new Error(`Embedding provider error (${response.status}): ${(await response.text()).slice(0,500)}`);
 const body=await response.json() as EmbeddingResponse;
 if(!body.data || body.data.length!==input.length) throw new Error("Embedding provider returned an unexpected response.");
 return body.data.map(x=>x.embedding);
}
export async function embedMemory(id:string,title:string,content:string){
 const [vector]=await embedTexts([`${title}\n${content}`]);
 db.prepare("INSERT INTO embedding_cache(memory_id,provider,model,vector_json,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(memory_id) DO UPDATE SET provider=excluded.provider,model=excluded.model,vector_json=excluded.vector_json,updated_at=excluded.updated_at")
 .run(id,process.env.AI_PROVIDER ?? "openai-compatible",process.env.EMBEDDING_MODEL,JSON.stringify(vector),new Date().toISOString());
 return vector;
}
export function cosine(a:number[],b:number[]){
 if(a.length!==b.length||!a.length)return 0;
 let dot=0,aa=0,bb=0;for(let i=0;i<a.length;i++){dot+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];}
 return aa&&bb?dot/(Math.sqrt(aa)*Math.sqrt(bb)):0;
}
export async function chatJson<T>(system:string,user:string):Promise<T>{
 if(!process.env.AI_API_KEY || !process.env.AI_MODEL) throw new Error("AI reasoning is not configured. Set AI_API_KEY and AI_MODEL.");
 const response=await fetch(`${base()}/chat/completions`,{method:"POST",headers:headers(),body:JSON.stringify({model:process.env.AI_MODEL,temperature:0.2,response_format:{type:"json_object"},messages:[{role:"system",content:system},{role:"user",content:user}]})});
 if(!response.ok)throw new Error(`AI provider error (${response.status}): ${(await response.text()).slice(0,500)}`);
 const data=await response.json() as {choices?:{message?:{content?:string}}[]};
 const content=data.choices?.[0]?.message?.content;if(!content)throw new Error("AI provider returned no content.");
 return JSON.parse(content) as T;
}
