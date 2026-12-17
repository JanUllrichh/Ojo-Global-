import assert from "node:assert/strict";
import test from "node:test";
import { bboxArea, clipArea, haversineKm, splitBounds } from "../shared/bbox.js";
import { bandFor, binGrid } from "../shared/grid.js";
import { normalizeAdsb, normalizeOpenSky } from "../server/lib/aircraft.js";
import { parseAisMessage } from "../server/lib/aisstream.js";
import { nearbyScanners, parseFirms, parseWaze } from "../server/lib/feeds.js";
import { parseSiri } from "../server/lib/mta.js";
import { toArrest, toComplaint } from "../server/lib/nyc.js";
import { parseTle, splitTrack, tleEpochIso } from "../server/lib/satellites.js";
import { shipTypeLabel } from "../server/lib/ships.js";
import { isPrivateIp } from "../server/lib/util.js";
import * as satellite from "satellite.js";

test("divide un bbox normal y la línea de cambio de fecha", () => {
  const nyc = splitBounds(40.4, -74.3, 41, -73.6);
  assert.equal(nyc.length, 1);
  assert.ok(bboxArea(nyc[0]) > 0.2 && bboxArea(nyc[0]) < 0.5);

  const dateLine = splitBounds(10, 170, 20, 190);
  assert.equal(dateLine.length, 2);
  assert.deepEqual(dateLine[0], { s: 10, w: 170, n: 20, e: 180 });
  assert.equal(dateLine[1].w, -180);
  assert.ok(Math.abs(dateLine[1].e - (-170)) < 1e-6);

  const world = splitBounds(-80, -180, 80, 180);
  assert.equal(world.length, 1);
  assert.equal(world[0].w, -180);
  assert.equal(world[0].e, 180);
});

test("recorta un área enorme alrededor del centro", () => {
  const { box, clipped } = clipArea({ s: 0, w: -50, n: 40, e: 50 }, 25);
  assert.equal(clipped, true);
  assert.ok(bboxArea(box) <= 25.01);
  assert.ok(Math.abs((box.s + box.n) / 2 - 20) < 0.01);
});

test("normaliza OpenSky y ADS-B", () => {
  const sky = normalizeOpenSky({
    states: [["abc123", "DAL1   ", "United States", 1, 1, -74.1, 40.7, 3000, false, 100, 90, -2, null, 3100, "1200", false, 0]],
  });
  assert.equal(sky[0].id, "abc123");
  assert.equal(sky[0].callsign, "DAL1");
  assert.equal(sky[0].country, "United States");
  assert.equal(sky[0].altFt, Math.round(3000 * 3.28084));
  assert.equal(sky[0].speedKt, Math.round(100 * 1.943844));
  assert.equal(sky[0].vertFpm, Math.round(-2 * 196.850394));
  assert.equal(sky[0].onGround, false);

  const adsb = normalizeAdsb({
    ac: [{ hex: "A1B2C3", flight: "UAL9  ", lat: 40.1, lon: -73.2, alt_baro: "ground", gs: 12, track: 10, baro_rate: 0, r: "N1", t: "B738" }],
  });
  assert.equal(adsb[0].onGround, true);
  assert.equal(adsb[0].altFt, 0);
  assert.equal(adsb[0].registration, "N1");
  assert.equal(adsb[0].callsign, "UAL9");
});

test("interpreta un aviso AIS y un feed Waze", () => {
  const ship = parseAisMessage({
    MessageType: "PositionReport",
    MetaData: { MMSI: 123456789, ShipName: "EJEMPLO", latitude: 40.6, longitude: -74.02 },
    Message: { PositionReport: { Sog: 12.4, Cog: 86.2, TrueHeading: 87, Latitude: 40.61, Longitude: -74.03, NavigationalStatus: 0 } },
  });
  assert.equal(ship.mmsi, "123456789");
  assert.equal(ship.name, "EJEMPLO");
  assert.equal(ship.lat, 40.61);
  assert.equal(ship.speed, 12.4);
  assert.equal(shipTypeLabel(70), "Carga");
  assert.equal(parseAisMessage({ MessageType: "SubscriptionConfirmation", Message: {} }), null);

  const waze = parseWaze({
    alerts: [{ uuid: "a1", type: "POLICE", street: "Broadway", location: { x: -73.98, y: 40.75 } }],
    jams: [{ uuid: "j1", street: "FDR", speedKMH: 8, line: [{ x: -73.97, y: 40.74 }, { x: -73.96, y: 40.75 }] }],
  });
  assert.equal(waze.alerts[0].type, "POLICE");
  assert.equal(waze.jams[0].line.length, 2);
});

test("no reenvía datos demográficos de la NYPD", () => {
  const complaint = toComplaint({
    cmplnt_num: "1",
    cmplnt_fr_dt: "2026-12-01T00:00:00.000",
    cmplnt_fr_tm: "20:15:00",
    ofns_desc: "PETIT LARCENY",
    law_cat_cd: "MISDEMEANOR",
    boro_nm: "MANHATTAN",
    prem_typ_desc: "STREET",
    latitude: "40.75",
    longitude: "-73.99",
    susp_age_group: "25-44",
    susp_race: "WHITE",
    susp_sex: "M",
    vic_age_group: "18-24",
    vic_race: "BLACK",
    vic_sex: "F",
  });
  const encoded = JSON.stringify(complaint);
  assert.equal(encoded.includes("WHITE"), false);
  assert.equal(encoded.includes("BLACK"), false);
  assert.equal(encoded.includes("susp"), false);
  assert.equal(complaint.offense, "PETIT LARCENY");
  assert.equal(complaint.law, "MISDEMEANOR");

  const arrest = toArrest({
    arrest_key: "9",
    arrest_date: "2026-12-02T00:00:00.000",
    ofns_desc: "ASSAULT",
    pd_desc: "ASSAULT 3",
    law_cat_cd: "M",
    arrest_boro: "K",
    latitude: "40.6",
    longitude: "-73.9",
    age_group: "25-44",
    perp_sex: "M",
    perp_race: "WHITE HISPANIC",
  });
  assert.equal(JSON.stringify(arrest).includes("HISPANIC"), false);
  assert.equal(arrest.borough, "Brooklyn");
  assert.equal(arrest.law, "MISDEMEANOR");
});

test("propaga la ISS desde un TLE público y parte la traza en el antimeridiano", () => {
  const line1 = "1 25544U 98067A   26350.86939867  .00005630  00000+0  10689-3 0  9992";
  const line2 = "2 25544  51.6312 115.9453 0007056 136.8403 223.3140 15.49902583600075";
  const parsed = parseTle(`ISS (ZARYA)\n${line1}\n${line2}\n`);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].line1.length, 69);
  const epoch = tleEpochIso(line1);
  assert.ok(epoch.startsWith("2026-12-"));
  const satrec = satellite.twoline2satrec(line1, line2);
  const pv = satellite.propagate(satrec, new Date("2026-12-17T12:00:00Z"));
  const geo = satellite.eciToGeodetic(pv.position, satellite.gstime(new Date("2026-12-17T12:00:00Z")));
  const lat = satellite.degreesLat(geo.latitude);
  assert.ok(Math.abs(lat) <= 52);
  assert.ok(geo.height > 300 && geo.height < 500);

  const segments = splitTrack([
    [10, 170],
    [10, 179],
    [10, -179],
    [10, -170],
  ]);
  assert.equal(segments.length, 2);
});

test("rechaza IPs privadas y clasifica la densidad", () => {
  assert.equal(isPrivateIp("127.0.0.1"), true);
  assert.equal(isPrivateIp("10.1.2.3"), true);
  assert.equal(isPrivateIp("192.168.1.9"), true);
  assert.equal(isPrivateIp("8.8.8.8"), false);
  assert.equal(isPrivateIp("::1"), true);
  assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);

  const bins = binGrid(
    [
      { lat: 40.71, lon: -74.01 },
      { lat: 40.711, lon: -74.011 },
      { lat: 40.8, lon: -73.9 },
    ],
    0.05,
  );
  assert.equal(bins.length, 2);
  assert.equal(bandFor(1, 0.01), "baja");
  assert.equal(bandFor(4, 0.01), "media");
  assert.equal(bandFor(9, 0.01), "alta");
  assert.ok(haversineKm(40.71, -74, 40.71, -73) > 80);
});

test("la radio de Nueva York incluye el estado, no solo el centroide más cercano", () => {
  const nyc = nearbyScanners(40.71, -74);
  assert.ok(nyc.states.some((state) => state.name === "Nueva York"));
  assert.ok(nyc.states.length <= 4);
  assert.equal(nearbyScanners(51.5, -0.12).states.length, 0);
});

test("lee CSV de FIRMS y un error SIRI sin inventar buses", () => {
  const points = parseFirms("latitude,longitude,acq_date,confidence,frp\n40.1,-74.2,2026-12-17,high,12.5\n");
  assert.equal(points.length, 1);
  assert.equal(points[0].confidence, "high");
  assert.throws(
    () =>
      parseSiri({
        Siri: { ServiceDelivery: { VehicleMonitoringDelivery: [{ ErrorCondition: { Description: "bad key" } }] } },
      }),
    (error) => error instanceof Error && error.message.includes("bad key"),
  );
});
