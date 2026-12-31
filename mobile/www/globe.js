/* The globe of the start page, as on the web app's sign-in page (apps/web/src/components/phone/signin/globe.ts): the lit half is the daylight of this moment, a line for each time zone, the amber one is this phone's. */
"use strict";
(() => {
  const RAD = Math.PI / 180;
  const R = 108;
  const near = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

  function sunAt(date) {
    const day = (date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / 86_400_000;
    const year = ((2 * Math.PI) / 365.25) * (day - 80);
    const ahead = 9.87 * Math.sin(2 * year) - 7.53 * Math.cos(year) - 1.5 * Math.sin(year);
    return { lat: 23.44 * Math.sin(year), lon: near((720 - (date.getUTCHours() * 60 + date.getUTCMinutes() + ahead)) / 4) };
  }

  const globe = document.getElementById("globe");
  function draw(name, d, turn) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", name);
    path.setAttribute("d", d);
    if (turn) path.setAttribute("transform", `rotate(${turn.toFixed(1)})`);
    globe.append(path);
  }

  const now = new Date();
  const here = (-now.getTimezoneOffset() / 60) * 15;
  const view = here + 24;
  const sun = sunAt(now);
  const beside = near(sun.lon - view) * RAD;
  const toUs = Math.cos(sun.lat * RAD) * Math.cos(beside);
  const turn = Math.atan2(-Math.sin(sun.lat * RAD), Math.cos(sun.lat * RAD) * Math.sin(beside)) / RAD;
  draw("lit", `M0 ${-R}A${R} ${R} 0 0 1 0 ${R}A${(Math.abs(toUs) * R).toFixed(1)} ${R} 0 0 ${toUs > 0 ? 1 : 0} 0 ${-R}z`, turn);

  const meridian = (lon) => {
    const side = Math.sin(near(lon - view) * RAD) * R;
    return `M0 ${-R}A${Math.abs(side).toFixed(1)} ${R} 0 0 ${side > 0 ? 1 : 0} 0 ${R}`;
  };
  for (let lon = 0; lon < 360; lon += 15) if (Math.abs(near(lon - view)) < 89) draw("line", meridian(lon));
  for (const lat of [-60, -30, 0, 30, 60]) {
    const x = Math.cos(lat * RAD) * R;
    draw("line", `M${-x} ${-Math.sin(lat * RAD) * R}H${x}`);
  }
  draw("here", meridian(here));
})();
