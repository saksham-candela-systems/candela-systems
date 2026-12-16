import { neon } from "@neondatabase/serverless";
const sql = neon(process.env.DATABASE_URL!);
for (const p of ['%downlight%','%4/0%','%carbon monoxide%','%strobe%','%vanity%','% LED %fixture%']) console.log(p, (await sql`select description, unit from rate_catalogue where description ilike ${p} limit 3`).map(r=>`${r.description} [${r.unit}]`));
