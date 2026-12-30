/**
 * The page around a package, on the separate address: the SCORM 1.2 functions it looks for in its parent window (window.API), and a frame
 * for its own pages. It knows nobody: the package gets the same name for everybody, and what it stored the last time.
 */
import { createHash } from "node:crypto";
import type { HrLearningScormCommit } from "@timesheet/shared";

/** Data inside a script element: nothing in it can end the element. */
const embedded = (value: unknown) => JSON.stringify(value).replaceAll(/[<>&\u2028\u2029]/g, (c) => `\\u${c.codePointAt(0)!.toString(16).padStart(4, "0")}`);

export interface PlayerFacts {
  launch: string;
  /** Where to say that something changed. */
  app: string;
  /** Of the person and the lesson, for a package that insists on an id. It can't be turned back. */
  learner: string;
  saved: HrLearningScormCommit;
  /** Finished before: it is only looked at again. */
  review: boolean;
}
export const learnerOf = (...parts: string[]): string => createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 16);

export const playerPage = (facts: PlayerFacts): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Course</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="player.css">
</head>
<body>
<script type="application/json" id="facts">${embedded(facts)}</script>
<iframe id="course" title="Course" allow="autoplay; fullscreen"></iframe>
<script src="player.js"></script>
</body>
</html>
`;
export const PLAYER_CSS = "html,body{margin:0;height:100%;background:#fff}iframe{display:block;width:100%;height:100%;border:0}";

/** Runs in the browser. Values are strings, as SCORM 1.2 has them. */
export const PLAYER_JS = String.raw`(function () {
  "use strict";
  var facts = JSON.parse(document.getElementById("facts").textContent);
  var saved = facts.saved || {};
  var values = {
    "cmi.core.student_id": facts.learner,
    "cmi.core.student_name": "Learner",
    "cmi.core.lesson_location": saved.location || "",
    "cmi.core.credit": facts.review ? "no-credit" : "credit",
    "cmi.core.lesson_status": saved.status || "not attempted",
    "cmi.core.entry": saved.suspend || saved.location ? "resume" : "ab-initio",
    "cmi.core.score.raw": saved.score === undefined ? "" : String(saved.score),
    "cmi.core.score.min": "0",
    "cmi.core.score.max": "100",
    "cmi.core.total_time": "0000:00:00",
    "cmi.core.lesson_mode": facts.review ? "review" : "normal",
    "cmi.suspend_data": saved.suspend || "",
    "cmi.launch_data": "",
    "cmi.comments": ""
  };
  var LISTS = {
    "cmi.core._children": "student_id,student_name,lesson_location,credit,lesson_status,entry,score,total_time,lesson_mode,exit,session_time",
    "cmi.core.score._children": "raw,min,max",
    "cmi.interactions._children": "id,time,type,correct_responses,weighting,student_response,result,latency",
    "cmi.interactions._count": "0",
    "cmi.objectives._children": "id,score,status",
    "cmi.objectives._count": "0"
  };
  var READ_ONLY = ["cmi.core.student_id", "cmi.core.student_name", "cmi.core.credit", "cmi.core.entry", "cmi.core.total_time", "cmi.core.lesson_mode", "cmi.launch_data"];
  var STATUS = ["passed", "completed", "failed", "incomplete", "browsed", "not attempted"];
  var open = false;
  var finished = false;
  var error = "0";
  var last = "";
  var timer = null;
  var running = false;
  var again = false;

  function report() {
    var score = parseFloat(values["cmi.core.score.raw"]);
    var body = { status: values["cmi.core.lesson_status"], location: values["cmi.core.lesson_location"].slice(0, 255) };
    if (values["cmi.suspend_data"].length <= 64000) body.suspend = values["cmi.suspend_data"];
    if (score >= 0 && score <= 100) body.score = score;
    return JSON.stringify(body);
  }
  function send(leaving) {
    var body = report();
    if (body === last) return;
    if (running && !leaving) { again = true; return; }
    running = true;
    last = body;
    // A page that is being left may send at most about 64 KB.
    fetch("commit", { method: "POST", headers: { "Content-Type": "application/json" }, body: body, keepalive: body.length < 60000 })
      .then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
      .then(function (r) { window.parent.postMessage({ type: "timesphere-learning", done: r.done === true }, facts.app); })
      .catch(function () { last = ""; window.parent.postMessage({ type: "timesphere-learning", failed: true }, facts.app); })
      .then(function () { running = false; if (again) { again = false; send(false); } });
  }
  function soon() { if (timer === null) timer = setTimeout(function () { timer = null; send(false); }, 1500); }
  function answer(code, value) { error = code; return value; }

  window.API = {
    LMSInitialize: function () {
      if (open || finished) return answer("101", "false");
      open = true;
      if (values["cmi.core.lesson_status"] === "not attempted") values["cmi.core.lesson_status"] = "incomplete";
      return answer("0", "true");
    },
    LMSGetValue: function (name) {
      if (!open) return answer("301", "");
      name = String(name);
      if (Object.prototype.hasOwnProperty.call(values, name)) return answer("0", values[name]);
      if (Object.prototype.hasOwnProperty.call(LISTS, name)) return answer("0", LISTS[name]);
      return answer("401", "");
    },
    LMSSetValue: function (name, value) {
      if (!open) return answer("301", "false");
      name = String(name);
      value = String(value);
      if (READ_ONLY.indexOf(name) >= 0) return answer("403", "false");
      if (Object.prototype.hasOwnProperty.call(LISTS, name)) return answer("402", "false");
      if (name === "cmi.core.lesson_status" && STATUS.indexOf(value) < 0) return answer("405", "false");
      if (name === "cmi.core.score.raw" && value !== "" && !(parseFloat(value) >= 0 && parseFloat(value) <= 100)) return answer("405", "false");
      if (Object.prototype.hasOwnProperty.call(values, name)) { values[name] = value; soon(); return answer("0", "true"); }
      // Accepted and dropped: answers to single questions, objectives, times and preferences are not kept.
      return /^cmi\./.test(name) ? answer("0", "true") : answer("401", "false");
    },
    LMSCommit: function () {
      if (!open) return answer("301", "false");
      send(false);
      return answer("0", "true");
    },
    LMSFinish: function () {
      if (!open) return answer("301", "false");
      open = false;
      finished = true;
      send(true);
      return answer("0", "true");
    },
    LMSGetLastError: function () { return error; },
    LMSGetErrorString: function (code) { return String(code) === "0" ? "No error" : "Error " + code; },
    LMSGetDiagnostic: function (code) { return "Error " + (code || error); }
  };
  window.addEventListener("pagehide", function () { if (open || finished) send(true); });
  document.getElementById("course").src = "c/" + facts.launch.replace(/^[^?#]*/, function (path) { return path.split("/").map(encodeURIComponent).join("/"); });
})();
`;
