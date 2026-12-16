import { getDb } from "@/lib/db";
import * as S from "@/server/db/schema";
import { eq } from "drizzle-orm";
const db = await getDb();
const [r] = await db.select().from(S.lightingTakeoffs).where(eq(S.lightingTakeoffs.id, 17));
const res = r.result ? JSON.parse(r.result) : null;
console.log(r.status, r.updatedAt, JSON.parse(r.decisions).map((d: Record<string, unknown>) => ({ subject: d.subject, choice: d.choice, rejected: d.rejected, building: d.building, actor: d.actor, reason: d.reason, candidates: d.candidates })));
console.log(res?.bid?.lines.map((l: { building: string; code: string; qty: number | null }) => `${l.building} ${l.code} ${l.qty}`));
