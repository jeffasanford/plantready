// Live job postings for a region from Adzuna (https://developer.adzuna.com).
// Needs ADZUNA_APP_ID and ADZUNA_APP_KEY in Vercel. Results are cached at Vercel's edge for 6 hours
// so we stay well under Adzuna's free limits.

const WHERE = {
  LA:  ["Lake Charles, Louisiana", "Baton Rouge, Louisiana", "New Orleans, Louisiana", "Cameron, Louisiana"],
  TXG: ["Houston, Texas", "Beaumont, Texas", "Corpus Christi, Texas", "Freeport, Texas"],
  PER: ["Midland, Texas", "Odessa, Texas", "Pecos, Texas", "Carlsbad, New Mexico"],
  MC:  ["Oklahoma", "Kansas"],
  OV:  ["Pittsburgh, Pennsylvania", "Ohio", "West Virginia"],
  GL:  ["Chicago, Illinois", "Whiting, Indiana", "Toledo, Ohio", "Detroit, Michigan"],
  CA:  ["Los Angeles, California", "Martinez, California", "Bakersfield, California"],
  PNW: ["Anacortes, Washington", "Bellingham, Washington", "Tacoma, Washington"],
  MSAL: ["Pascagoula, Mississippi", "Gulfport, Mississippi", "Mobile, Alabama"],
  EC: ["Linden, New Jersey", "Philadelphia, Pennsylvania", "Wilmington, Delaware", "Baltimore, Maryland", "Savannah, Georgia"]
};

// Each work type runs one or more Adzuna searches per town; results are merged, then filtered below.
const SEARCH = {
  plant: [
    { title_only: "operator", what_or: "process refinery chemical plant lng petrochemical gas pipeline terminal utilities", what_exclude: "forklift truck cdl crane loader" },
    { title_only: "technician", what_or: "process refinery chemical petrochemical lng", what_exclude: "hvac automotive pharmacy dental" }
  ],
  ta:    [{ what_or: "turnaround shutdown outage pipefitter boilermaker millwright scaffold insulator rigger", what_exclude: "retail restaurant nurse sales store" }],
  new:   [
    { what_or: "operator trainee helper apprentice", what_exclude: "senior lead manager supervisor engineer retail restaurant nurse sales store pharmacy medical dental veterinary teacher customer" },
    { title_only: "operator", what_or: "process refinery chemical plant lng petrochemical", what_exclude: "senior lead forklift truck cdl crane" }
  ],
  dc:    [{ what: "data center", what_or: "technician facilities critical operations engineer electrician mechanical", what_exclude: "sales software developer analyst recruiter" }]
};

// Adzuna matches keywords anywhere in a listing, so we also check each job's title and state ourselves.
const STATES = {
  LA: ["Louisiana"], TXG: ["Texas"], PER: ["Texas", "New Mexico"], MC: ["Oklahoma", "Kansas"],
  OV: ["Pennsylvania", "Ohio", "West Virginia"], GL: ["Illinois", "Indiana", "Ohio", "Michigan"],
  CA: ["California"], PNW: ["Washington"], MSAL: ["Mississippi", "Alabama"],
  EC: ["New Jersey", "Pennsylvania", "Delaware", "Maryland", "Georgia"]
};
const JUNK = /\b(truck|driver|owner operators?|otr|cdla?|forklift|reach truck|loader|car wash|restaurant|crew member|cashier|retail|store|nurse|rn\b|lpn|dental|physician|pharmac|therapist|teacher|instructor|sales|recruit|software|developer|sap\b|c\+\+|java|marketing|account|call center|customer service|pilot|massage|caregiver|cook|server|barista|crane)\b/i;
const TITLE = {
  plant: /\b(operator|technician|tech)\b/i,
  ta: /\b(pipefitter|pipe fitter|fitter|boilermaker|millwright|scaffold|insulator|rigger|welder|helper|fire ?watch|hole ?watch|turnaround|shutdown|outage|craft|ironworker|electrician|instrument|i&e|foreman|mechanic)/i,
  new: /\b(trainee|helper|apprentice|entry|junior|operator|technician|laborer|fire ?watch|hole ?watch)\b/i,
  dc: /\b(data cent|critical|facilit|electric|mechanical|hvac|chiller|controls|bms|technician|operator|engineer)/i
};
const STRONG = /\b(process|refin|chemical|petro|lng|control room|board operator|plant)/i;
const PLANTY = /\b(process|plant|refin|chemical|petro|lng|gas|board|control room|field|outside|production|utilit|power|water|wastewater|pipeline|compressor|terminal|operations)\b/i;
// Hospitals, labs, factories-on-a-machine and other work that shares the word "operator" or "technician".
const OFFTRADE = /\b(sterile|surgical|medical|clinic|hospital|patient|pharmacy|laboratory send|lab send|telecom|election|paratransit|transit|bus\b|sensor|cnc|router|pallet|scale operator|meter read|supply chain|allied|propulsion|machine operator|assembly|tool ?& ?die|automotive|express maintenance|quality technician|sewing|print|press operator|tunnel|peeler|roto|mold)\b/i;
const OFFCO = /\b(ochsner|methodist|providence|health|clinic|hospital|medical|toyota|serco|transdev|state of louisiana|city of)\b/i;
// Real plant words in the title push a job to the top of the list.
const RANK = /\b(process|chemical|control room|board|refin|lng|petro|field operator|outside operator|terminal|plant operator|production operator|operator trainee|apprentice)\b/i;
const keep = (j, track, q, region, near) => {
  const t = j.title;
  if (!near) { const st = (j.area || [])[1]; if (st && !STATES[region].includes(st)) return false; }
  // A typed search can be a job title ("process operator") or a company ("Turner Industries"):
  // every word must show up in the job title or the company name.
  if (q) { const hay = (t + " " + (j.company || "")).toLowerCase();
    return q.toLowerCase().split(/\s+/).filter(w => w.length > 1).every(w => hay.includes(w)) && !JUNK.test(t); }
  if (JUNK.test(t) || !TITLE[track].test(t)) return false;
  if ((track === "plant" || track === "new") && (OFFTRADE.test(t) || OFFCO.test(j.company || ""))) return false;
  if (track === "plant") return PLANTY.test(t) || STRONG.test(j.snippet || "");
  if (track === "dc") return /data cent|critical/i.test(t + " " + (j.company || "") + " " + (j.snippet || ""));
  return true;
};

const clean = s => String(s || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

export default async function handler(req, res) {
  const id = process.env.ADZUNA_APP_ID, key = process.env.ADZUNA_APP_KEY;
  if (!id || !key) return res.status(200).json({ code: "not_configured", jobs: [] });

  const region = WHERE[req.query.region] ? req.query.region : "LA";
  const track = SEARCH[req.query.track] ? req.query.track : "plant";
  const q = String(req.query.q || "").slice(0, 60).trim();
  // Optional: a city, state or ZIP the visitor typed. When set it replaces the region's preset towns.
  const near = String(req.query.where || "").replace(/[^\w\s,.'-]/g, "").slice(0, 60).trim();

  // Typed search: one pass over the whole posting (finds companies), one over job titles only (finds more of that job).
  const sets = q ? [{ what: q }, { title_only: q }] : SEARCH[track];
  try {
    const places = near ? [near] : WHERE[region];
    const fails = [];
    const calls = places.flatMap(where => sets.map(params => ({ where, params })));
    const lists = await Promise.all(calls.map(async ({ where, params }) => {
      const u = new URL("https://api.adzuna.com/v1/api/jobs/us/search/1");
      Object.entries({ app_id: id, app_key: key, results_per_page: "50", max_days_old: "30", sort_by: "date",
        where, distance: near ? "50" : "60", "content-type": "application/json", ...params }).forEach(([k, v]) => u.searchParams.set(k, v));
      const r = await fetch(u);
      if (!r.ok) { const t = (await r.text()).slice(0, 300); console.error("Adzuna", r.status, t); fails.push({ status: r.status, detail: t.replace(/app_(id|key)=[^&\s"]+/g, "") }); return []; }
      return (await r.json()).results || [];
    }));
    const seen = new Set();
    const jobs = lists.flat()
      .filter(j => j && !seen.has(j.id) && seen.add(j.id))
      .map(j => ({
        id: String(j.id),
        title: clean(j.title),
        company: clean(j.company?.display_name),
        location: clean(j.location?.display_name),
        area: j.location?.area || [],
        created: j.created,
        url: j.redirect_url,
        snippet: clean(j.description).slice(0, 600),
        salary: j.salary_is_predicted === "1" || j.salary_is_predicted === 1 ? null
          : (j.salary_min || j.salary_max) ? { min: j.salary_min, max: j.salary_max } : null
      }))
      .filter(j => j.title && j.url && keep(j, track, q, region, near))
      .map(({ area, ...j }) => j)
      .sort((a, b) => (RANK.test(b.title) - RANK.test(a.title)) || (new Date(b.created) - new Date(a.created)))
      .slice(0, 40);
    if (!jobs.length && fails.length === calls.length) {
      // Every Adzuna request failed: say so, and don't cache the failure.
      res.setHeader("Cache-Control", "no-store");
      return res.status(502).json({ code: "upstream", status: fails[0].status, detail: fails[0].detail.slice(0, 200), jobs: [] });
    }
    // Cache good results for 6 hours; an empty list only for 10 minutes so it can recover quickly.
    res.setHeader("Cache-Control", jobs.length ? "s-maxage=21600, stale-while-revalidate=86400" : "s-maxage=600");
    res.status(200).json({ jobs, region, track, q, where: near });
  } catch (e) {
    console.error(e);
    res.status(502).json({ code: "error", jobs: [] });
  }
}
