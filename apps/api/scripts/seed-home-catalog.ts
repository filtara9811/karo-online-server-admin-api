/**
 * Fill Quick Service home so it isn't blank: deactivate junk roots, order
 * Home/Legal/Finance first, ensure Body Massage / Electrician / Cleaner + items.
 *
 *   npx tsx scripts/seed-home-catalog.ts
 */
import "dotenv/config";
import { randomUUID } from "crypto";
import { getPool } from "../src/lib/pg-client.js";

async function main() {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("begin");

    const junk = await client.query(`
      update categories set is_active = false, updated_at = now()
      where parent_id is null
        and lower(name) in (
          'abdull','ashu','education services','gold category',
          'kitchen product','more services','marketing'
        )
      returning name`);
    console.log("deactivated", junk.rows.map((r) => r.name));

    const order: [string, number, string][] = [
      ["Home Services", 1, "🔧"],
      ["Legal Services", 2, "⚖️"],
      ["Finance Services", 3, "💰"],
      ["Health Services", 4, "🏥"],
      ["Delivery", 5, "📦"],
      ["Fashion", 6, "👗"],
      ["IT Services", 7, "💻"],
      ["Social Media Services", 8, "📱"],
    ];
    for (const [name, sort, icon] of order) {
      await client.query(
        `update categories set sort_order=$2, icon=coalesce(nullif(icon,''), $3), is_active=true, updated_at=now()
         where parent_id is null and lower(name)=lower($1)`,
        [name, sort, icon],
      );
    }

    const home = await client.query(
      `select id from categories where parent_id is null and lower(name)='home services' limit 1`,
    );
    const homeId = home.rows[0]?.id as string | undefined;
    if (!homeId) throw new Error("Home Services missing");

    const serviceType = await client.query(`select id from catalog_types where lower(name)='service' limit 1`);
    const typeId = (serviceType.rows[0]?.id as string | undefined) ?? null;

    const showcase: { name: string; slug: string; icon: string; sort: number; items: string[] | null }[] = [
      { name: "Body Massage", slug: "body-massage", icon: "💆", sort: 1, items: ["Full body massage", "Head massage", "Foot massage"] },
      { name: "Electrician", slug: "electrician", icon: "⚡", sort: 2, items: ["Fan / switch", "Wiring", "MCB trip"] },
      { name: "Cleaner", slug: "home-cleaning", icon: "🧹", sort: 3, items: ["Home cleaning", "Bathroom deep clean", "Sofa shampoo"] },
      { name: "Plumber", slug: "plumber", icon: "🔩", sort: 4, items: ["Tap leak", "Blocked drain", "Motor fitting"] },
      { name: "AC  sarvice", slug: "ac-service", icon: "❄️", sort: 5, items: null },
      { name: "Carpenter", slug: "carpenter", icon: "🪚", sort: 6, items: null },
      { name: "Beauty Parlour", slug: "beauty-parlour", icon: "💅", sort: 7, items: ["Facial", "Threading", "Waxing"] },
      { name: "Salon", slug: "salon", icon: "💇", sort: 8, items: ["Haircut", "Hair spa", "Beard trim"] },
      { name: "Chef", slug: "chef", icon: "👨‍🍳", sort: 9, items: null },
      { name: "Animal Pet Care", slug: "pet-care", icon: "🐕", sort: 10, items: null },
    ];

    for (const s of showcase) {
      let row = await client.query(
        `select id from categories where parent_id=$1 and lower(name)=lower($2) limit 1`,
        [homeId, s.name],
      );
      let id = row.rows[0]?.id as string | undefined;
      if (!id) {
        id = randomUUID();
        await client.query(
          `insert into categories (id, name, slug, parent_id, icon, sort_order, type_id, is_active, created_at, updated_at)
           values ($1,$2,$3,$4,$5,$6,$7,true,now(),now())`,
          [id, s.name, s.slug, homeId, s.icon, s.sort, typeId],
        );
        console.log("created", s.name);
      } else {
        await client.query(
          `update categories set icon=$2, sort_order=$3, is_active=true, updated_at=now() where id=$1`,
          [id, s.icon, s.sort],
        );
      }
      if (!s.items) continue;
      for (let i = 0; i < s.items.length; i++) {
        const iname = s.items[i];
        const exists = await client.query(
          `select id from catalog_items where category_id=$1 and lower(name)=lower($2) limit 1`,
          [id, iname],
        );
        if (exists.rows[0]) continue;
        await client.query(
          `insert into catalog_items (id, name, category_id, icon, sort_order, is_active, is_listed, created_at, updated_at)
           values ($1,$2,$3,$4,$5,true,true,now(),now())`,
          [randomUUID(), iname, id, s.icon, i + 1],
        );
        console.log("  item", s.name, ">", iname);
      }
    }

    await client.query(
      `
      update categories set sort_order = 100 + coalesce(sort_order,0), updated_at=now()
      where parent_id=$1
        and lower(name) not in (
          'body massage','electrician','cleaner','plumber','ac  sarvice','carpenter',
          'beauty parlour','salon','chef','animal pet care'
        )
        and coalesce(sort_order,0) < 50
    `,
      [homeId],
    );

    const legal = await client.query(
      `select id from categories where parent_id is null and lower(name)='legal services' limit 1`,
    );
    if (legal.rows[0]) {
      const exists = await client.query(
        `select id from categories where parent_id=$1 and lower(name)='property papers' limit 1`,
        [legal.rows[0].id],
      );
      let pid = exists.rows[0]?.id as string | undefined;
      if (!pid) {
        pid = randomUUID();
        await client.query(
          `insert into categories (id, name, slug, parent_id, icon, sort_order, type_id, is_active, created_at, updated_at)
           values ($1,'Property papers','property-papers',$2,'⚖️',1,$3,true,now(),now())`,
          [pid, legal.rows[0].id, typeId],
        );
      }
      for (const [i, iname] of ["Sale deed", "Registry help", "Mutation"].entries()) {
        const hit = await client.query(
          `select 1 from catalog_items where category_id=$1 and lower(name)=lower($2)`,
          [pid, iname],
        );
        if (hit.rowCount) continue;
        await client.query(
          `insert into catalog_items (id, name, category_id, icon, sort_order, is_active, is_listed, created_at, updated_at)
           values ($1,$2,$3,'⚖️',$4,true,true,now(),now())`,
          [randomUUID(), iname, pid, i + 1],
        );
      }
    }

    await client.query("commit");
    console.log("seed-home-catalog done");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
