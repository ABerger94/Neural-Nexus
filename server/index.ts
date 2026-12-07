import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { registerAgentRoutes } from "./routes/agents.js";

const app = Fastify({ logger: true, bodyLimit: 1_000_000 });

await app.register(cors, {
  origin: ["http://127.0.0.1:5173", "http://localhost:5173"],
  methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"]
});

app.get("/api/health", async () => ({ ok: true, service: "Neural Nexus API" }));
await registerAgentRoutes(app);

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 4317);

try {
  await app.listen({ host, port });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
