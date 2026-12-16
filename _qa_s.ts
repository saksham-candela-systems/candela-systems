import { getDb } from "@/lib/db";
import * as S from "@/server/db/schema";
import { eq } from "drizzle-orm";
const db = await getDb();
const [r] = await db.select().from(S.lightingTakeoffs).where(eq(S.lightingTakeoffs.id, 17));
const s = JSON.parse(r.settings);
console.log("version", s.version, "conflicts", s.conflicts?.length, "profitBase", JSON.stringify(s.profitBase));
for (const k of ["laborRate","overhead","profit","bond","materialTax","allowance"]) console.log(k, JSON.stringify(s.values?.[k]));
