window.VENNELA = window.VENNELA || {};

window.VENNELA.Tools = (() => {
  "use strict";

  const DECLARATIONS = [
    {
      name: "manage_memory",
      description: "Save, list, or delete long-term facts about Naveen (preferences, goals, stories, projects).",
      parameters: {
        type: "OBJECT",
        properties: {
          action: { type: "STRING", enum: ["save", "list", "delete"] },
          fact: { type: "STRING" },
          index: { type: "INTEGER" }
        },
        required: ["action"]
      }
    },
    {
      name: "set_mood",
      description: "Shift Vennela's active emotional mood to match Naveen's vibe.",
      parameters: {
        type: "OBJECT",
        properties: {
          mood: { type: "STRING", enum: ["playful", "comfort", "focus"] }
        },
        required: ["mood"]
      }
    },
    {
      name: "manage_tasks",
      description: "Add, list, toggle done, or delete items on Naveen's daily task checklist.",
      parameters: {
        type: "OBJECT",
        properties: {
          action: { type: "STRING", enum: ["add", "list", "toggle", "delete"] },
          title: { type: "STRING" },
          index: { type: "INTEGER" }
        },
        required: ["action"]
      }
    },
    {
      name: "manage_notes",
      description: "Add, list, search, or delete persistent HUD notes.",
      parameters: {
        type: "OBJECT",
        properties: {
          action: { type: "STRING", enum: ["add", "list", "search", "delete"] },
          content: { type: "STRING" },
          index: { type: "INTEGER" }
        },
        required: ["action"]
      }
    },
    {
      name: "calculate_expression",
      description: "Safely evaluate math expressions (+,-,*,/,%,^,(),pi,e,sin,cos,tan,sqrt,abs,log,ln,floor,ceil,round).",
      parameters: {
        type: "OBJECT",
        properties: { expression: { type: "STRING" } },
        required: ["expression"]
      }
    },
    {
      name: "set_timer",
      description: "Start a countdown timer (1-86400 seconds) with audio/voice alert.",
      parameters: {
        type: "OBJECT",
        properties: {
          seconds: { type: "INTEGER" },
          label: { type: "STRING" }
        },
        required: ["seconds", "label"]
      }
    },
    {
      name: "get_system_telemetry",
      description: "Return live time, timezone, network, battery, CPU threads, viewport, mood, tasks, timers, notes, and memory count.",
      parameters: { type: "OBJECT", properties: {} }
    },
    {
      name: "set_hud_protocol",
      description: "Switch HUD visual theme.",
      parameters: {
        type: "OBJECT",
        properties: { protocol: { type: "STRING", enum: ["NORMAL", "STEALTH", "ALERT"] } },
        required: ["protocol"]
      }
    },
    {
      name: "open_safe_url",
      description: "Open a verified https:// or http:// URL in a new tab.",
      parameters: {
        type: "OBJECT",
        properties: { url: { type: "STRING" } },
        required: ["url"]
      }
    }
  ];

  const safeUrl = u => {
    try { const x = new URL(u); return x.protocol === "https:" || x.protocol === "http:"; }
    catch { return false; }
  };

  function safeMath(raw) {
    const s = String(raw || "").trim();
    if (!s || s.length > 200) throw new Error("Invalid expression length.");
    const toks = []; let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (/\s/.test(c)) { i++; continue; }
      if (/[0-9.]/.test(c)) {
        let n = "", d = 0;
        while (i < s.length && /[0-9.]/.test(s[i])) { if (s[i] === "." && ++d > 1) throw new Error("Bad number."); n += s[i++]; }
        toks.push({ t: "n", v: parseFloat(n) }); continue;
      }
      if (/[a-zA-Z]/.test(c)) {
        let id = ""; while (i < s.length && /[a-zA-Z]/.test(s[i])) id += s[i++];
        toks.push({ t: "i", v: id.toLowerCase() }); continue;
      }
      if ("+-*/%^()".includes(c)) { toks.push({ t: "o", v: c }); i++; continue; }
      throw new Error(`Illegal char '${c}'`);
    }
    let p = 0; const pk = () => toks[p], nx = () => toks[p++];
    const FN = { sin: Math.sin, cos: Math.cos, tan: Math.tan, sqrt: Math.sqrt, abs: Math.abs, log: Math.log10, ln: Math.log, floor: Math.floor, ceil: Math.ceil, round: Math.round };
    const add = () => { let l = mul(); while (pk()?.v === "+" || pk()?.v === "-") { const o = nx().v, r = mul(); l = o === "+" ? l + r : l - r; } return l; };
    const mul = () => { let l = una(); while ("*/%".includes(pk()?.v)) { const o = nx().v, r = una(); if ((o === "/" || o === "%") && r === 0) throw new Error("Div by zero."); l = o === "*" ? l * r : o === "/" ? l / r : l % r; } return l; };
    const una = () => (pk()?.v === "+" || pk()?.v === "-") ? (nx().v === "-" ? -una() : una()) : pow();
    const pow = () => { const b = pri(); return pk()?.v === "^" ? (nx(), Math.pow(b, una())) : b; };
    const pri = () => {
      const k = pk(); if (!k) throw new Error("Unexpected end.");
      if (k.t === "n") { nx(); return k.v; }
      if (k.t === "i") {
        nx(); if (k.v === "pi") return Math.PI; if (k.v === "e") return Math.E;
        if (!FN[k.v]) throw new Error(`Unknown '${k.v}'`);
        if (nx()?.v !== "(") throw new Error("Expected '('");
        const v = add(); if (nx()?.v !== ")") throw new Error("Expected ')'");
        return FN[k.v](v);
      }
      if (k.v === "(") { nx(); const v = add(); if (nx()?.v !== ")") throw new Error("Unmatched '('"); return v; }
      throw new Error(`Unexpected '${k.v}'`);
    };
    const out = add();
    if (p !== toks.length || !Number.isFinite(out)) throw new Error("Evaluation error.");
    return Number(out.toPrecision(12));
  }

  async function execute(name, a = {}, ctx) {
    if (name === "manage_memory") {
      if (a.action === "save" && a.fact) {
        ctx.state.memory.push(String(a.fact).slice(0, 240));
        ctx.saveMemory(); ctx.logTool(name, "Saved fact");
        return { status: "saved", count: ctx.state.memory.length };
      }
      if (a.action === "delete") {
        const i = Number(a.index) - 1;
        if (Number.isInteger(i) && i >= 0 && i < ctx.state.memory.length) {
          const rm = ctx.state.memory.splice(i, 1)[0];
          ctx.saveMemory(); ctx.logTool(name, `Forgot #${i + 1}`);
          return { status: "deleted", removed: rm };
        }
        return { error: "Invalid index" };
      }
      ctx.logTool(name, "Listed");
      return { memory: ctx.state.memory };
    }

    if (name === "set_mood") {
      const m = window.VENNELA.Persona.setMood(String(a.mood || "playful").toLowerCase());
      ctx.setMoodUI(m); ctx.logTool(name, m.toUpperCase());
      return { status: "updated", mood: m };
    }

    if (name === "manage_tasks") {
      const tasks = ctx.state.tasks;
      if (a.action === "add" && a.title) {
        tasks.push({ title: String(a.title).slice(0, 160), done: false });
        ctx.saveTasks(); ctx.logTool(name, `Added: ${String(a.title).slice(0, 30)}`);
        return { status: "added", count: tasks.length };
      }
      if (a.action === "toggle") {
        const i = Number(a.index) - 1;
        if (Number.isInteger(i) && i >= 0 && i < tasks.length) {
          tasks[i].done = !tasks[i].done;
          ctx.saveTasks(); ctx.logTool(name, `${tasks[i].done ? "Done" : "Reopened"} #${i + 1}`);
          return { status: "updated", task: tasks[i] };
        }
        return { error: "Invalid index" };
      }
      if (a.action === "delete") {
        const i = Number(a.index) - 1;
        if (Number.isInteger(i) && i >= 0 && i < tasks.length) {
          const rm = tasks.splice(i, 1)[0];
          ctx.saveTasks(); ctx.logTool(name, `Del #${i + 1}`);
          return { status: "deleted", removed: rm.title };
        }
        return { error: "Invalid index" };
      }
      ctx.logTool(name, "Listed");
      return { tasks: tasks.map((t, i) => ({ index: i + 1, title: t.title, done: t.done })) };
    }

    if (name === "manage_notes") {
      if (a.action === "add" && a.content) {
        ctx.state.notes.push(String(a.content).slice(0, 300));
        ctx.saveNotes(); ctx.logTool(name, "Added");
        return { status: "added", count: ctx.state.notes.length };
      }
      if (a.action === "search" && a.content) {
        const q = String(a.content).toLowerCase();
        const m = ctx.state.notes.map((n, i) => ({ index: i + 1, text: n })).filter(x => x.text.toLowerCase().includes(q));
        ctx.logTool(name, `${m.length} hits`);
        return { matches: m };
      }
      if (a.action === "delete") {
        const i = Number(a.index) - 1;
        if (Number.isInteger(i) && i >= 0 && i < ctx.state.notes.length) {
          const rm = ctx.state.notes.splice(i, 1)[0];
          ctx.saveNotes(); ctx.logTool(name, `Del #${i + 1}`);
          return { status: "deleted", removed: rm };
        }
        return { error: "Invalid index" };
      }
      ctx.logTool(name, "Listed");
      return { notes: ctx.state.notes };
    }

    if (name === "calculate_expression") {
      try { const v = safeMath(a.expression); ctx.logTool(name, `${a.expression} = ${v}`); return { ok: true, result: v }; }
      catch (e) { ctx.logTool(name, e.message); return { ok: false, error: e.message }; }
    }

    if (name === "set_timer") {
      const sec = Math.min(86400, Math.max(1, parseInt(a.seconds, 10) || 0));
      const lbl = String(a.label || "Timer").slice(0, 70);
      ctx.addTimer(sec, lbl); ctx.logTool(name, `${sec}s (${lbl})`);
      return { status: "started", seconds: sec, label: lbl };
    }

    if (name === "get_system_telemetry") {
      ctx.logTool(name, "Snapshot");
      return ctx.getTelemetry();
    }

    if (name === "set_hud_protocol") {
      const p = ctx.setProtocol(a.protocol);
      ctx.logTool(name, p);
      return { status: "updated", protocol: p };
    }

    if (name === "open_safe_url") {
      if (!safeUrl(a.url)) { ctx.logTool(name, "BLOCKED"); return { status: "blocked", reason: "HTTPS/HTTP only" }; }
      window.open(a.url, "_blank", "noopener,noreferrer");
      ctx.logTool(name, a.url);
      return { status: "opened", url: a.url };
    }

    return { error: `Unknown tool ${name}` };
  }

  return { DECLARATIONS, safeUrl, safeMath, execute };
})();