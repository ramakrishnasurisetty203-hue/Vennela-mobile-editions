window.VENNELA = window.VENNELA || {};

window.VENNELA.Brain = (() => {
  "use strict";

  const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
  const FALLBACK_MODELS = ["gemini-3.8-flash", "gemini-3.5-flash-lite"];
  const MAX_HOPS = 6;
  const COMPACT_TRIGGER = 30;
  const KEEP_RECENT = 16;

  function abortableDelay(ms, sig) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      if (sig) {
        sig.addEventListener("abort", () => {
          clearTimeout(t);
          reject(new DOMException("Aborted", "AbortError"));
        }, { once: true });
      }
    });
  }

  function buildModelChain(primary) {
    const chain = [primary];
    for (const fb of FALLBACK_MODELS) {
      if (!chain.includes(fb)) chain.push(fb);
    }
    return chain;
  }

  function prepHistory(hist, mode) {
    if (mode === "agent") return hist;
    const cleaned = [];
    for (const turn of hist) {
      const parts = (turn.parts || []).filter(p => p.text || p.inlineData);
      if (!parts.length) continue;
      const prev = cleaned[cleaned.length - 1];
      if (prev && prev.role === turn.role) prev.parts.push(...parts);
      else cleaned.push({ role: turn.role, parts: [...parts] });
    }
    return cleaned;
  }

  async function compactHistory({ key, history, summary = "", signal }) {
    if (history.length <= COMPACT_TRIGGER) return { history, summary, compacted: false };

    let splitAt = history.length - KEEP_RECENT;
    while (splitAt < history.length - 4) {
      const t = history[splitAt];
      if (t.role === "user" && t.parts?.some(p => typeof p.text === "string")) break;
      splitAt++;
    }
    if (splitAt <= 0 || splitAt >= history.length - 2) {
      return { history, summary, compacted: false };
    }

    const oldTurns = history.slice(0, splitAt);
    const kept = history.slice(splitAt);
    const lines = [];
    for (const t of oldTurns) {
      const txt = (t.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join(" ").trim();
      if (txt) lines.push(`${t.role === "user" ? "Naveen" : "Vennela"}: ${txt.slice(0, 260)}`);
    }
    const transcript = lines.join("\n").slice(-4500);
    if (!transcript) return { history: kept, summary, compacted: true };

    const prompt = `Condense this earlier chat into a tight bullet summary (max 120 words) capturing key facts, goals, code/decisions, and emotional tone. Preserve important details from any previous summary.\n\nPrevious summary:\n${summary || "(none)"}\n\nNew turns to fold in:\n${transcript}`;

    try {
      const res = await fetch(`${API_BASE}/gemini-3.5-flash-lite:generateContent`, {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }] })
      });
      if (res.ok) {
        const j = await res.json();
        const out = (j?.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("").trim();
        if (out) return { history: kept, summary: out.slice(0, 900), compacted: true };
      }
    } catch {}

    const fallbackDigest = lines.slice(-6).join(" | ").slice(0, 600);
    const merged = summary ? `${summary}\n• Recent: ${fallbackDigest}` : fallbackDigest;
    return { history: kept, summary: merged.slice(-900), compacted: true };
  }

  async function streamTurn({ key, model, mode, contents, systemPrompt, signal, onDelta, onStatus, onLatency, onFallback }) {
    const chain = buildModelChain(model);
    const tools = mode === "search"
      ? [{ google_search: {} }]
      : [{ functionDeclarations: window.VENNELA.Tools.DECLARATIONS }];

    let res = null;
    let activeModel = model;
    let lastErr = "Request failed.";

    outer: for (let mIdx = 0; mIdx < chain.length; mIdx++) {
      activeModel = chain[mIdx];
      const hasNext = mIdx < chain.length - 1;
      if (mIdx > 0) {
        onStatus?.("thinking", `FALLBACK: ${activeModel.replace("gemini-", "")}`);
        onFallback?.(activeModel);
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        const t0 = performance.now();
        res = await fetch(`${API_BASE}/${encodeURIComponent(activeModel)}:streamGenerateContent?alt=sse`, {
          method: "POST",
          signal,
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents,
            tools
          })
        });

        if (res.ok) {
          res._t0 = t0;
          break outer;
        }

        let msg = `HTTP ${res.status}`;
        try { msg = (await res.json())?.error?.message || msg; } catch {}
        lastErr = msg;

        const overloaded = res.status === 503 || res.status === 429 || /high demand|overloaded|unavailable/i.test(msg);
        if (res.status === 404 && hasNext) continue outer;
        if (overloaded && attempt === 0) {
          onStatus?.("thinking", "RETRYING...");
          await abortableDelay(1200, signal);
          continue;
        }
        if (overloaded && hasNext) continue outer;
        throw new Error(msg);
      }
    }

    if (!res || !res.ok) throw new Error(lastErr);

    const t0 = res._t0 || performance.now();
    let ttft = false;
    const reader = res.body.getReader();
    const dec = new TextDecoder("utf-8");
    const partsOut = [];
    const calls = [];
    const srcs = new Map();
    const safeUrl = window.VENNELA.Tools.safeUrl;
    let buf = "", text = "", thought = "";

    const eat = raw => {
      if (!raw || raw === "[DONE]") return;
      let j;
      try { j = JSON.parse(raw); } catch { return; }
      const cand = j?.candidates?.[0];
      const ps = cand?.content?.parts || [];
      if (ps.length && !ttft) {
        ttft = true;
        onLatency?.(Math.round(performance.now() - t0));
        onStatus?.("streaming", "STREAMING...");
      }
      for (const p of ps) {
        if (p.functionCall || p.thoughtSignature) {
          partsOut.push(p);
        } else {
          const prev = partsOut[partsOut.length - 1];
          if (prev && typeof prev.text === "string" && typeof p.text === "string" && Boolean(prev.thought) === Boolean(p.thought) && !prev.thoughtSignature) {
            prev.text += p.text;
          } else {
            partsOut.push({ ...p });
          }
        }
        if (p.functionCall) calls.push(p.functionCall);
        else if (p.thought && p.text) thought += p.text;
        else if (p.text) text += p.text;
      }
      for (const g of (cand?.groundingMetadata?.groundingChunks || [])) {
        if (g?.web?.uri && safeUrl(g.web.uri)) {
          srcs.set(g.web.uri, g.web.title || new URL(g.web.uri).hostname);
        }
      }
      onDelta?.(text);
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || "";
      for (const l of lines) if (l.startsWith("data:")) eat(l.slice(5).trim());
    }
    if (buf.startsWith("data:")) eat(buf.slice(5).trim());

    return {
      content: { role: "model", parts: partsOut },
      calls,
      text,
      thought,
      usedModel: activeModel,
      srcs: Array.from(srcs, ([uri, title]) => ({ uri, title }))
    };
  }

  async function runAgent({ key, model, mode, history, memory, summary, signal, toolCtx, onDelta, onStatus, onLatency, onFallback }) {
    let hops = 0, full = "", th = "", allSrc = [], usedModel = model;

    while (hops++ < MAX_HOPS) {
      const systemPrompt = window.VENNELA.Persona.buildSystemPrompt(memory, summary);
      const turn = await streamTurn({
        key,
        model: usedModel,
        mode,
        contents: prepHistory(history, mode),
        systemPrompt,
        signal,
        onStatus,
        onLatency,
        onFallback,
        onDelta: d => { if (d) onDelta?.(full + d); }
      });

      usedModel = turn.usedModel;
      if (!turn.content.parts.length) throw new Error("Empty or filtered response.");

      history.push(turn.content);
      full += turn.text;
      if (turn.thought) th += turn.thought + "\n";
      allSrc = allSrc.concat(turn.srcs);

      if (!turn.calls.length) break;

      onStatus?.("thinking", "RUNNING TOOLS...");
      const resp = [];
      for (const fc of turn.calls) {
        const result = await window.VENNELA.Tools.execute(fc.name, fc.args, toolCtx);
        resp.push({ functionResponse: { name: fc.name, response: { result } } });
      }
      history.push({ role: "user", parts: resp });
    }

    return { text: full.trim() || "Task completed.", thought: th.trim(), srcs: allSrc, usedModel };
  }

  return { runAgent, compactHistory };
})(); 