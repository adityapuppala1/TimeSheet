/* The globe of the start page: the land and the daylight of this moment, as in the web app (apps/web/src/components/marketing/landing/globe-earth.ts, where the rough map comes from). The amber line is this phone's own time zone. It turns by itself for a while, faster while an address is checked, and follows a finger. */
"use strict";
(() => {
  const RAD = Math.PI / 180;
  const LAND = {
    "80": [[-95, -65], [-55, -20], [55, 105]],
    "70": [[-165, -145], [-130, -65], [-55, -22], [10, 180]],
    "60": [[-165, -140], [-135, -96], [-78, -62], [-50, -42], [5, 165]],
    "50": [[-130, -55], [-10, 145], [155, 162]],
    "40": [[-125, -72], [-10, 142]],
    "30": [[-118, -78], [-10, 122]],
    "20": [[-108, -95], [-17, 40], [42, 58], [70, 88], [92, 122]],
    "10": [[-92, -83], [-75, -60], [-15, 48], [75, 80], [98, 108], [120, 126]],
    "0": [[-80, -50], [10, 42], [98, 118], [120, 140]],
    "-10": [[-78, -36], [13, 40], [125, 150]],
    "-20": [[-72, -40], [14, 36], [44, 50], [115, 148]],
    "-30": [[-72, -50], [16, 31], [115, 152]],
    "-40": [[-73, -62], [142, 148], [172, 178]],
    "-50": [[-75, -68]],
    "-70": [[0, 160]],
    "-80": [[-180, 180]]
  };
  const FRAME_MS = 1000 / 30;
  const RESTS_AFTER_MS = 45000;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  const canvas = document.getElementById("globe");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const vec = (lat, lon) => [Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD), Math.cos(lat * RAD) * Math.cos(lon * RAD)];
  const isLand = (lat, lon) => (LAND[String(Math.round(lat / 10) * 10)] ?? []).some(([west, east]) => lon >= west && lon <= east);
  const dots = [];
  for (let lat = -84; lat <= 84; lat += 3) {
    const step = 3 / Math.max(Math.cos(lat * RAD), 0.25);
    for (let lon = -180; lon < 180; lon += step) if (isLand(lat, lon)) dots.push(vec(lat, lon));
  }

  const here = (-new Date().getTimezoneOffset() / 60) * 15;
  let yaw = -here * RAD;
  let pitch = 0.32;
  let lit = [];
  let litAt = 0;
  let size = 0;

  function daylight() {
    const now = new Date();
    const day = (Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - Date.UTC(now.getUTCFullYear(), 0, 0)) / 864e5;
    const sun = vec(-23.44 * Math.cos((2 * Math.PI * (day + 10)) / 365), -(now.getUTCHours() + now.getUTCMinutes() / 60 - 12) * 15);
    lit = dots.map((v) => v[0] * sun[0] + v[1] * sun[1] + v[2] * sun[2] > -0.05);
  }

  /** Where a point of the earth stands in the picture. The third value is above 0 on the side that faces us. */
  function place(v) {
    const x = v[0] * Math.cos(yaw) + v[2] * Math.sin(yaw);
    const z = -v[0] * Math.sin(yaw) + v[2] * Math.cos(yaw);
    const radius = size * 0.498;
    return [size / 2 + x * radius, size / 2 - (v[1] * Math.cos(pitch) - z * Math.sin(pitch)) * radius, v[1] * Math.sin(pitch) + z * Math.cos(pitch)];
  }

  function curve(at, colour, width) {
    ctx.beginPath();
    let down = false;
    for (let i = 0; i <= 48; i++) {
      const [x, y, depth] = place(at(i / 48));
      if (depth > 0 && down) ctx.lineTo(x, y);
      else if (depth > 0) ctx.moveTo(x, y);
      down = depth > 0;
    }
    ctx.strokeStyle = colour;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  function draw() {
    if (!litAt || performance.now() - litAt > 60000) {
      litAt = performance.now() || 1;
      daylight();
    }
    const scale = canvas.width / size;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, size, size);
    const sea = ctx.createRadialGradient(size * 0.35, size * 0.3, size * 0.05, size / 2, size / 2, size * 0.498);
    sea.addColorStop(0, "#2f8fd6");
    sea.addColorStop(0.55, "#12508f");
    sea.addColorStop(1, "#0a2a57");
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size * 0.498, 0, 7);
    ctx.fillStyle = sea;
    ctx.fill();
    for (let lon = -180; lon < 180; lon += 30) curve((t) => vec(-90 + t * 180, lon), "rgb(255 255 255 / 0.1)", 1);
    for (let lat = -60; lat <= 60; lat += 30) curve((t) => vec(lat, -180 + t * 360), "rgb(255 255 255 / 0.1)", 1);
    dots.forEach((v, i) => {
      const [x, y, depth] = place(v);
      if (depth <= 0.05) return;
      ctx.fillStyle = lit[i] ? "#d2ffdf" : "#ffcf85";
      ctx.globalAlpha = (lit[i] ? 0.42 : 0.32) + 0.55 * depth;
      ctx.fillRect(x - 1.1, y - 1.1, 2.2, 2.2);
    });
    ctx.globalAlpha = 1;
    curve((t) => vec(-90 + t * 180, here), "#ffb224", 2);
  }

  let speed = 0;
  let hurried = false;
  let held = null;
  let began = 0;
  let last = 0;
  let frame = 0;

  function tick(now) {
    frame = 0;
    if (calm.matches) return draw();
    const past = now - last;
    if (past >= FRAME_MS) {
      last = now;
      const wanted = hurried ? 0.0022 : now - began < RESTS_AFTER_MS ? 0.00016 : 0;
      if (!held) {
        speed += (wanted - speed) * 0.06;
        yaw += speed * Math.min(past, 80);
      }
      draw();
      if (!held && wanted === 0 && Math.abs(speed) < 0.00001) return;
    }
    frame = requestAnimationFrame(tick);
  }
  function wake() {
    began = last = performance.now();
    if (!frame && !calm.matches) frame = requestAnimationFrame(tick);
  }

  canvas.addEventListener("pointerdown", (event) => {
    held = { x: event.clientX, y: event.clientY, at: event.timeStamp };
    speed = 0;
    canvas.setPointerCapture(event.pointerId);
    wake();
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!held) return;
    const by = (event.clientX - held.x) * 0.009;
    yaw += by;
    pitch = Math.max(-0.6, Math.min(0.9, pitch + (event.clientY - held.y) * 0.004));
    speed = Math.max(-0.006, Math.min(0.006, by / Math.max(event.timeStamp - held.at, 8)));
    held = { x: event.clientX, y: event.clientY, at: event.timeStamp };
    if (calm.matches) draw();
  });
  for (const end of ["pointerup", "pointercancel"]) {
    canvas.addEventListener(end, () => {
      held = null;
      wake();
    });
  }

  // The scene is smaller while the keyboard is up.
  new ResizeObserver(() => {
    size = canvas.clientWidth;
    if (!size) return;
    canvas.width = canvas.height = Math.round(size * Math.min(window.devicePixelRatio || 1, 2));
    draw();
  }).observe(canvas);
  calm.addEventListener("change", wake);
  window.addEventListener("timesphere:shown", wake);
  window.globe = {
    hurry(on) {
      hurried = on;
      wake();
    }
  };
  wake();
})();
