import { neon } from "@neondatabase/serverless";
const sql = neon(process.env.DATABASE_URL!);
const [t]=await sql.query(`select result from lighting_takeoffs where id=8`);
const r = typeof t.result==="string"?JSON.parse(t.result):t.result;
console.log(Object.keys(r));
const pre:Record<string,number>={}; let sup=0, notext=0;
for (const s of r.sheets){ const p=(s.sheet.match(/^[A-Z]+/)||["?"])[0]; pre[p]=(pre[p]||0)+1; if(s.superseded)sup++; if(!s.hasText)notext++; }
console.log(r.sheets.length, pre, {sup, notext});
for (const s of r.sheets.filter((s:any)=>/^(E|ED|TD|AV|TR|TL|T)\d/.test(s.sheet))) console.log(s.sheet, s.superseded?"SUP":"", s.issue, s.kind, s.page, s.title);
for (const k of Object.keys(r)) if(k!=="sheets") console.log(k, JSON.stringify(r[k]).slice(0,400));
