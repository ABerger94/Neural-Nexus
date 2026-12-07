import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import {registerWorkspaceRoutes} from "./routes/workspace.js";
const app=Fastify({logger:true,bodyLimit:1_000_000});
await app.register(cors,{origin:["http://127.0.0.1:5173","http://localhost:5173"],methods:["GET","POST","PATCH","DELETE","OPTIONS"]});
app.get("/api/health",async()=>({ok:true,service:"Neural Nexus"}));
await registerWorkspaceRoutes(app);
const host=process.env.HOST??"127.0.0.1",port=Number(process.env.PORT??4317);
try{await app.listen({host,port});}catch(e){app.log.error(e);process.exit(1);}
