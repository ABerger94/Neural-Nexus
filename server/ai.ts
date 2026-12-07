import { db } from "./db.js";

type EmbeddingResponse={data?:{embedding:number[]}[]};
type ChatResponse={choices?:{message?:{content?:string}}[]};
const openRouterBase="https://openrouter.ai/api/v1";
function key(provider:"openrouter"|"gemini"){return provider==="openrouter"?process.env.OPENROUTER_API_KEY:process.env.GEMINI_API_KEY;}
function configured(provider:"openrouter"|"gemini",kind:"chat"|"embedding"){return Boolean(key(provider)&&(kind==="chat"?(provider==="openrouter"?process.env.OPENROUTER_CHAT_MODEL:process.env.GEMINI_CHAT_MODEL):(provider==="openrouter"?process.env.OPENROUTER_EMBEDDING_MODEL:process.env.GEMINI_EMBEDDING_MODEL)));}
export function activeEmbedding(){const provider=(process.env.AI_EMBEDDING_PROVIDER??"openrouter") as "openrouter"|"gemini";return {provider,model:model(provider,"embedding")};}
export function aiConfigured(){return configured((process.env.AI_EMBEDDING_PROVIDER??"openrouter") as "openrouter"|"gemini","embedding");}
function model(provider:"openrouter"|"gemini",kind:"chat"|"embedding"){return kind==="chat"?(provider==="openrouter"?process.env.OPENROUTER_CHAT_MODEL:process.env.GEMINI_CHAT_MODEL):(provider==="openrouter"?process.env.OPENROUTER_EMBEDDING_MODEL:process.env.GEMINI_EMBEDDING_MODEL);}
async function embedOne(provider:"openrouter"|"gemini",input:string):Promise<number[]>{
 const selected=model(provider,"embedding");if(!selected||!key(provider))throw new Error(provider+" embeddings are not configured.");
 if(provider==="openrouter"){
  const response=await fetch(openRouterBase+"/embeddings",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+key(provider)},body:JSON.stringify({model:selected,input,encoding_format:"float"})});
  if(!response.ok)throw new Error("OpenRouter embeddings error ("+response.status+"): "+(await response.text()).slice(0,400));
  const body=await response.json() as EmbeddingResponse;if(!body.data?.[0]?.embedding)throw new Error("OpenRouter returned no embedding.");return body.data[0].embedding;
 }
 const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(selected)+":embedContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":key(provider)!},body:JSON.stringify({model:"models/"+selected,content:{parts:[{text:input}]},taskType:"RETRIEVAL_DOCUMENT"})});
 if(!response.ok)throw new Error("Gemini embeddings error ("+response.status+"): "+(await response.text()).slice(0,400));
 const body=await response.json() as {embedding?:{values?:number[]}};if(!body.embedding?.values)throw new Error("Gemini returned no embedding.");return body.embedding.values;
}
export async function embedTexts(input:string[]):Promise<number[][]>{
 const provider=(process.env.AI_EMBEDDING_PROVIDER??"openrouter") as "openrouter"|"gemini";
 if(!["openrouter","gemini"].includes(provider))throw new Error("AI_EMBEDDING_PROVIDER must be openrouter or gemini.");
 if(!configured(provider,"embedding"))throw new Error("Configure the selected embedding provider and model in .env.");
 return Promise.all(input.map(x=>embedOne(provider,x)));
}
export async function embedMemory(id:string,title:string,content:string){
 const provider=(process.env.AI_EMBEDDING_PROVIDER??"openrouter") as "openrouter"|"gemini";
 const [vector]=await embedTexts([title+"\n"+content]);
 db.prepare("INSERT INTO embedding_cache(memory_id,provider,model,vector_json,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(memory_id) DO UPDATE SET provider=excluded.provider,model=excluded.model,vector_json=excluded.vector_json,updated_at=excluded.updated_at")
 .run(id,provider,model(provider,"embedding"),JSON.stringify(vector),new Date().toISOString());return vector;
}
export function cosine(a:number[],b:number[]){if(a.length!==b.length||!a.length)return 0;let dot=0,aa=0,bb=0;for(let i=0;i<a.length;i++){dot+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];}return aa&&bb?dot/(Math.sqrt(aa)*Math.sqrt(bb)):0;}
export async function chatJson<T>(system:string,user:string):Promise<T>{
 const provider=(process.env.AI_CHAT_PROVIDER??"openrouter") as "openrouter"|"gemini",selected=model(provider,"chat");
 if(!["openrouter","gemini"].includes(provider)||!selected||!key(provider))throw new Error("Configure AI_CHAT_PROVIDER, its API key, and chat model.");
 let content:string|undefined;
 if(provider==="openrouter"){
  const response=await fetch(openRouterBase+"/chat/completions",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+key(provider)},body:JSON.stringify({model:selected,temperature:0.2,response_format:{type:"json_object"},messages:[{role:"system",content:system},{role:"user",content:user}]})});
  if(!response.ok)throw new Error("OpenRouter chat error ("+response.status+"): "+(await response.text()).slice(0,400));
  content=(await response.json() as ChatResponse).choices?.[0]?.message?.content;
 }else{
  const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+encodeURIComponent(selected)+":generateContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":key(provider)!},body:JSON.stringify({systemInstruction:{parts:[{text:system}]},contents:[{role:"user",parts:[{text:user}]}],generationConfig:{temperature:0.2,responseMimeType:"application/json"}})});
  if(!response.ok)throw new Error("Gemini chat error ("+response.status+"): "+(await response.text()).slice(0,400));
  const body=await response.json() as {candidates?:{content?:{parts?:{text?:string}[]}}[]};content=body.candidates?.[0]?.content?.parts?.map(p=>p.text??"").join("");
 }
 if(!content)throw new Error("AI provider returned no content.");return JSON.parse(content) as T;
}
