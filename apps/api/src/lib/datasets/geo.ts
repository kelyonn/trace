/**
 * Shared geography for the generated datasets: regions → countries → cities,
 * with market weights, growth and VAT so every domain sits on the same map.
 */
type Country = { name: string; iso: string; vat: number; weight: number; cities: string[] };
type Region = { name: string; growth: number; countries: Country[] };

export const GEO: Region[] = [
  {
    name: "North America",
    growth: 0.08,
    countries: [
      { name: "United States", iso: "US", vat: 0.07, weight: 30, cities: ["New York", "Los Angeles", "Chicago", "Houston", "Phoenix", "Seattle", "Atlanta", "Denver", "Boston", "Miami"] },
      { name: "Canada", iso: "CA", vat: 0.13, weight: 5, cities: ["Toronto", "Vancouver", "Montreal", "Calgary"] },
      { name: "Mexico", iso: "MX", vat: 0.16, weight: 4, cities: ["Mexico City", "Guadalajara", "Monterrey"] }
    ]
  },
  {
    name: "Latin America",
    growth: 0.22,
    countries: [
      { name: "Brazil", iso: "BR", vat: 0.17, weight: 5, cities: ["São Paulo", "Rio de Janeiro", "Belo Horizonte", "Curitiba"] },
      { name: "Argentina", iso: "AR", vat: 0.21, weight: 2, cities: ["Buenos Aires", "Córdoba", "Rosario"] },
      { name: "Chile", iso: "CL", vat: 0.19, weight: 1.5, cities: ["Santiago", "Valparaíso"] },
      { name: "Colombia", iso: "CO", vat: 0.19, weight: 1.5, cities: ["Bogotá", "Medellín", "Cali"] }
    ]
  },
  {
    name: "Europe",
    growth: 0.05,
    countries: [
      { name: "United Kingdom", iso: "GB", vat: 0.2, weight: 7, cities: ["London", "Manchester", "Birmingham", "Glasgow", "Leeds"] },
      { name: "Germany", iso: "DE", vat: 0.19, weight: 7, cities: ["Berlin", "Munich", "Hamburg", "Frankfurt", "Cologne"] },
      { name: "France", iso: "FR", vat: 0.2, weight: 6, cities: ["Paris", "Lyon", "Marseille", "Toulouse"] },
      { name: "Spain", iso: "ES", vat: 0.21, weight: 4, cities: ["Madrid", "Barcelona", "Valencia", "Seville"] },
      { name: "Italy", iso: "IT", vat: 0.22, weight: 4, cities: ["Milan", "Rome", "Turin", "Naples"] },
      { name: "Netherlands", iso: "NL", vat: 0.21, weight: 2.5, cities: ["Amsterdam", "Rotterdam", "Utrecht"] },
      { name: "Sweden", iso: "SE", vat: 0.25, weight: 1.5, cities: ["Stockholm", "Gothenburg", "Malmö"] },
      { name: "Poland", iso: "PL", vat: 0.23, weight: 2, cities: ["Warsaw", "Kraków", "Wrocław"] },
      { name: "Portugal", iso: "PT", vat: 0.23, weight: 1, cities: ["Lisbon", "Porto"] }
    ]
  },
  {
    name: "Middle East & Africa",
    growth: 0.25,
    countries: [
      { name: "United Arab Emirates", iso: "AE", vat: 0.05, weight: 2, cities: ["Dubai", "Abu Dhabi"] },
      { name: "Saudi Arabia", iso: "SA", vat: 0.15, weight: 2, cities: ["Riyadh", "Jeddah"] },
      { name: "South Africa", iso: "ZA", vat: 0.15, weight: 1.5, cities: ["Johannesburg", "Cape Town", "Durban"] },
      { name: "Nigeria", iso: "NG", vat: 0.075, weight: 1, cities: ["Lagos", "Abuja"] },
      { name: "Kenya", iso: "KE", vat: 0.16, weight: 0.8, cities: ["Nairobi", "Mombasa"] },
      { name: "Egypt", iso: "EG", vat: 0.14, weight: 1, cities: ["Cairo", "Alexandria"] }
    ]
  },
  {
    name: "Asia Pacific",
    growth: 0.3,
    countries: [
      { name: "Japan", iso: "JP", vat: 0.1, weight: 6, cities: ["Tokyo", "Osaka", "Nagoya", "Fukuoka"] },
      { name: "Australia", iso: "AU", vat: 0.1, weight: 3, cities: ["Sydney", "Melbourne", "Brisbane", "Perth"] },
      { name: "India", iso: "IN", vat: 0.18, weight: 5, cities: ["Mumbai", "Delhi", "Bengaluru", "Chennai", "Hyderabad"] },
      { name: "Singapore", iso: "SG", vat: 0.09, weight: 1.5, cities: ["Singapore"] },
      { name: "South Korea", iso: "KR", vat: 0.1, weight: 3, cities: ["Seoul", "Busan", "Incheon"] },
      { name: "Indonesia", iso: "ID", vat: 0.11, weight: 2, cities: ["Jakarta", "Surabaya"] },
      { name: "China", iso: "CN", vat: 0.13, weight: 6, cities: ["Shanghai", "Beijing", "Shenzhen", "Guangzhou", "Chengdu"] }
    ]
  }
];

export const FIRST_NAMES = [
  "Ana", "Ben", "Chen", "Dara", "Emil", "Fatma", "Goran", "Hana", "Ivo", "Jun", "Kofi", "Lena", "Mateo", "Nia", "Omar",
  "Priya", "Quinn", "Rosa", "Sven", "Tariq", "Uma", "Viktor", "Wen", "Ximena", "Yusuf", "Zara", "Aiko", "Bruno",
  "Chloé", "Diego", "Elif", "Farid", "Grace", "Hiro", "Isla", "Jonas", "Kira", "Luca", "Maya", "Noah", "Olu", "Paula"
];
export const LAST_NAMES = [
  "Silva", "Müller", "García", "Smith", "Tremblay", "Souza", "Tan", "Jones", "Otieno", "Novak", "Kim", "Rossi",
  "Nakamura", "Kowalski", "Haddad", "Okafor", "Johansson", "Dubois", "Patel", "Wang", "Fernández", "Nguyen",
  "Schmidt", "Costa", "Ivanova", "Moreau", "Sato", "Ali", "Mensah", "Larsen", "Romero", "Chen"
];

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
export const list = (xs: (string | number)[]) => `[${xs.map((x) => (typeof x === "number" ? String(x) : q(x))).join(", ")}]`;

/** Cumulative fractions (ending at 1) for weighted picks with the `wpick` macro. */
export function cum(weights: number[]): string {
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  return `[${weights.map((w, i) => (i === weights.length - 1 ? "1.0" : ((acc += w / total), acc.toFixed(6)))).join(", ")}]`;
}

/** Deterministic pseudo-random helpers, created per generation session. */
export const MACROS = `
CREATE OR REPLACE TEMP MACRO u(a, b) AS ((hash(a, b) % 1000003)::DOUBLE / 1000003);
CREATE OR REPLACE TEMP MACRO pick(arr, x) AS arr[1 + least(floor(x * len(arr))::INTEGER, len(arr) - 1)];
CREATE OR REPLACE TEMP MACRO wpick(arr, c, x) AS arr[1 + len(list_filter(c, lambda w: w < x))];
CREATE OR REPLACE TEMP MACRO person(i) AS pick(${list(FIRST_NAMES)}, u(i, 901)) || ' ' || pick(${list(LAST_NAMES)}, u(i, 902));
`;

/** regions, countries, cities (+ a temp table of city market weights). */
export function geoSql(withCities = true): string {
  const regions: string[] = [];
  const countries: string[] = [];
  const cities: string[] = [];
  const weights: string[] = [];
  let countryId = 0;
  let cityId = 0;
  GEO.forEach((r, ri) => {
    regions.push(`(${ri + 1}, ${q(r.name)})`);
    for (const c of r.countries) {
      countryId++;
      countries.push(`(${countryId}, ${q(c.name)}, ${q(c.iso)}, ${ri + 1}, ${c.vat})`);
      for (const city of c.cities) {
        cityId++;
        cities.push(`(${cityId}, ${q(city)}, ${countryId})`);
        weights.push(`(${cityId}, ${countryId}, ${ri + 1}, ${(c.weight / c.cities.length).toFixed(4)}, ${r.growth})`);
      }
    }
  });
  return `
CREATE TABLE regions (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL);
INSERT INTO regions VALUES ${regions.join(", ")};
CREATE TABLE countries (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, iso_code VARCHAR NOT NULL, region_id INTEGER NOT NULL REFERENCES regions(id), vat_rate DECIMAL(5, 3) NOT NULL);
INSERT INTO countries VALUES ${countries.join(", ")};
${withCities ? `CREATE TABLE cities (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, country_id INTEGER NOT NULL REFERENCES countries(id));
INSERT INTO cities VALUES ${cities.join(", ")};` : ""}
CREATE OR REPLACE TEMP TABLE geo_w AS
  SELECT *, (SUM(w) OVER (ORDER BY city_id) - w) / SUM(w) OVER () AS cum_lo
  FROM (VALUES ${weights.join(", ")}) t(city_id, country_id, region_id, w, growth);
CREATE OR REPLACE TEMP TABLE country_w AS
  SELECT country_id, region_id, any_value(growth) AS growth, SUM(w) AS w,
         (SUM(SUM(w)) OVER (ORDER BY country_id) - SUM(w)) / SUM(SUM(w)) OVER () AS cum_lo
  FROM geo_w GROUP BY country_id, region_id;
`;
}

/**
 * A daily calendar with a cumulative weight per day, for sampling dates with
 * growth, seasonality and weekday effects via an ASOF join on `cum_lo`.
 */
export function calendarSql(opts: {
  start: string;
  end: string;
  growth: number;
  monthly: number[];
  weekday: number[];
  extra?: string;
}): string {
  return `
CREATE OR REPLACE TEMP TABLE cal AS
WITH d AS (
  SELECT CAST(dt AS DATE) AS d FROM range(DATE '${opts.start}', DATE '${opts.end}', INTERVAL 1 DAY) t(dt)
), w AS (
  SELECT d,
    exp(${opts.growth} * (datediff('day', DATE '${opts.start}', d) / 365.25))
      * (${list(opts.monthly)})[month(d)]
      * (${list(opts.weekday)})[isodow(d)]
      ${opts.extra ? `* (${opts.extra})` : ""} AS w
  FROM d
)
SELECT d, year(d) AS yr, (SUM(w) OVER (ORDER BY d) - w) / SUM(w) OVER () AS cum_lo FROM w;
`;
}
