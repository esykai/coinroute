/* CoinRoute API providers: OpenAI-compatible Chat Completions, Anthropic Messages, Google Gemini and OpenAI Responses.
   Pure functions only: builds requests, lists models and parses both streamed (SSE) and plain JSON answers. */
(function (root) {
  'use strict';

  const PROVIDERS = [
    { id: 'openai', label: 'OpenAI-compatible', defaultUrl: 'https://api.openai.com/v1', keyPlaceholder: 'sk-…' },
    { id: 'anthropic', label: 'Claude (Anthropic)', defaultUrl: 'https://api.anthropic.com/v1', keyPlaceholder: 'sk-ant-…' },
    { id: 'google', label: 'Google (Gemini)', defaultUrl: 'https://generativelanguage.googleapis.com/v1beta', keyPlaceholder: 'AIza…' },
    { id: 'responses', label: 'OpenAI Responses', defaultUrl: 'https://api.openai.com/v1', keyPlaceholder: 'sk-…' },
  ];

  const normalizeProvider = (id) => (PROVIDERS.some((p) => p.id === id) ? id : 'openai');
  const trimBase = (u) => String(u || '').trim().replace(/\/+$/, '');
  function anthropicRoot(base) {
    const b = trimBase(base);
    return /\/v1$/i.test(b) ? b : `${b}/v1`;
  }
  function errorMessage(err) {
    if (!err) return '';
    if (typeof err === 'string') return err;
    if (typeof err.message === 'string') return err.message;
    try { return JSON.stringify(err); } catch (_) { return ''; }
  }
  function gatewayError(err) {
    const e = new Error(errorMessage(err));
    e.providerError = true;
    e.raw = typeof err === 'string' ? err : JSON.stringify(err);
    return e;
  }
  function normUsage(prompt, completion) {
    const p = Number(prompt) || 0;
    const c = Number(completion) || 0;
    return { prompt_tokens: p, completion_tokens: c, total_tokens: p + c };
  }

  // ---------- build chat requests ----------

  function buildRequest(provider, opts, variant, system, note) {
    const base = trimBase(opts.baseUrl);
    const key = opts.apiKey;
    const model = opts.model;
    const level = opts.reasoning;
    const maxTokens = opts.maxTokens;

    if (provider === 'anthropic') {
      const url = `${anthropicRoot(base)}/messages`;
      const headers = {
        'Content-Type': 'application/json',
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      };
      const body = { model, max_tokens: 4096, system, messages: [{ role: 'user', content: note }], stream: true };
      if (variant === 'requested' && level !== 'off') {
        const budget = { low: 2048, medium: 6144, high: 12288 }[level] || 2048;
        body.thinking = { type: 'enabled', budget_tokens: budget };
        body.max_tokens = budget + 6144;
      } else if (variant !== 'minimal') {
        body.temperature = 0.1;
      }
      return { url, headers, body };
    }

    if (provider === 'google') {
      const modelId = String(model || '').replace(/^models\//, '');
      const url = `${base}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`;
      const headers = { 'Content-Type': 'application/json', 'x-goog-api-key': key };
      const body = {
        contents: [{ role: 'user', parts: [{ text: note }] }],
        systemInstruction: { parts: [{ text: system }] },
      };
      if (variant !== 'minimal') body.generationConfig = { temperature: 0.1 };
      if (variant === 'requested') {
        const tc = {
          off: { thinkingBudget: 0 },
          low: { thinkingBudget: 2048, includeThoughts: true },
          medium: { thinkingBudget: 8192, includeThoughts: true },
          high: { thinkingBudget: 24576, includeThoughts: true },
        }[level];
        if (tc) body.generationConfig = { ...(body.generationConfig || {}), thinkingConfig: tc };
      }
      return { url, headers, body };
    }

    if (provider === 'responses') {
      const url = `${base}/responses`;
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
      const body = { model, instructions: system, input: note, stream: true };
      if (variant === 'requested') {
        body.max_output_tokens = maxTokens;
        body.reasoning = { effort: level === 'off' ? 'none' : level };
      }
      return { url, headers, body };
    }

    // OpenAI-compatible Chat Completions
    const url = `${base}/chat/completions`;
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` };
    const messages = [
      { role: 'system', content: system },
      { role: 'user', content: note },
    ];
    const body = { model, messages, stream: true };
    if (variant === 'requested') {
      body.temperature = 0.1;
      body.stream_options = { include_usage: true };
      body.max_tokens = maxTokens;
      body.reasoning_effort = level === 'off' ? 'none' : level;
    } else if (variant === 'plain') {
      body.stream_options = { include_usage: true };
    }
    return { url, headers, body };
  }

  // ---------- model discovery ----------

  function buildModelsRequest(provider, opts) {
    const base = trimBase(opts.baseUrl);
    const key = opts.apiKey;
    if (provider === 'anthropic') {
      return {
        url: `${anthropicRoot(base)}/models?limit=1000`,
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
      };
    }
    if (provider === 'google') {
      return { url: `${base}/models?pageSize=1000`, headers: { 'x-goog-api-key': key } };
    }
    return { url: `${base}/models`, headers: { Authorization: `Bearer ${key}` } };
  }

  function parseModels(provider, json, key) {
    const out = [];
    const seen = new Set();
    const push = (id, ctx) => {
      const clean = String(id || '').trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      out.push({ id: clean, ctx: typeof ctx === 'number' && isFinite(ctx) && ctx > 0 ? ctx : null });
    };

    if (provider === 'google') {
      for (const m of (json && Array.isArray(json.models) ? json.models : [])) {
        if (!m || typeof m.name !== 'string') continue;
        const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : null;
        if (methods && !methods.includes('generateContent')) continue;
        // Chat-only list: skip embeddings, image, speech and live-audio models.
        if (/embedding|imagen|image|tts|audio|live|robotics/i.test(m.name)) continue;
        push(m.name.replace(/^models\//, ''), m.inputTokenLimit);
      }
      return out;
    }
    const arr = json && Array.isArray(json.data) ? json.data : [];
    for (const m of arr) {
      if (!m || typeof m.id !== 'string') continue;
      if (/^(stt|tts)$/i.test(m.id)) continue;
      const mode = String(m.mode || '').toLowerCase();
      if (mode === 'audio_transcription' || mode === 'audio_speech' || mode === 'audio') continue;
      if (provider === 'openai' && mode === 'responses') continue;
      // Chat-only lists: skip embeddings, images, audio, moderation, legacy completions and other non-chat models.
      if (/embedding|dall-e|whisper|tts|stt|moderation|image|audio|realtime|transcribe|sora|search|omni|instruct|davinci|babbage|curie/i.test(m.id)) continue;
      const ctx = m.max_input_tokens || m.context_length || m.context_window || null;
      push(m.id, ctx);
    }
    return out;
  }

  // ---------- streamed (SSE) answer parsers ----------

  function createStream(provider, hooks) {
    const state = { content: '', reasoning: '', finish: null, usage: null, model: '', modelId: '' };
    const emitReason = () => { if (hooks && hooks.onReasoning) hooks.onReasoning(state.reasoning); };
    const emitContent = () => { if (hooks && hooks.onContent) hooks.onContent(state.content); };
    const addReason = (text) => { if (text) { state.reasoning += text; emitReason(); } };
    const addContent = (text) => { if (text) { state.content += text; emitContent(); } };

    const push = (line) => {
      const trimmed = String(line || '').trim();
      if (!trimmed || trimmed.startsWith(':') || trimmed.startsWith('event:')) return;
      if (!trimmed.startsWith('data:')) return;
      const payload = trimmed.slice(5).trim();
      if (!payload || payload === '[DONE]') return;
      let chunk;
      try { chunk = JSON.parse(payload); } catch (_) { return; }

      if (provider === 'anthropic') {
        if (chunk.type === 'error') throw gatewayError(chunk.error || chunk);
        if (chunk.type === 'message_start' && chunk.message) {
          if (chunk.message.model) state.model = chunk.message.model;
          const u = chunk.message.usage || {};
          state.usage = normUsage(u.input_tokens, u.output_tokens);
          return;
        }
        if (chunk.type === 'content_block_start' && chunk.content_block) {
          if (chunk.content_block.type === 'text') addContent(chunk.content_block.text || '');
          else if (chunk.content_block.type === 'thinking') addReason(chunk.content_block.thinking || '');
          return;
        }
        if (chunk.type === 'content_block_delta' && chunk.delta) {
          if (chunk.delta.type === 'text_delta') addContent(chunk.delta.text || '');
          else if (chunk.delta.type === 'thinking_delta') addReason(chunk.delta.thinking || '');
          return;
        }
        if (chunk.type === 'message_delta') {
          const reason = chunk.delta && chunk.delta.stop_reason;
          if (reason) state.finish = reason === 'max_tokens' ? 'length' : 'stop';
          const u = chunk.usage || {};
          if (u.output_tokens != null) {
            const p = state.usage ? state.usage.prompt_tokens : 0;
            state.usage = normUsage(p, u.output_tokens);
          }
          return;
        }
        return;
      }

      if (provider === 'google') {
        if (chunk.error) throw gatewayError(chunk.error);
        if (chunk.modelVersion) state.model = chunk.modelVersion;
        const um = chunk.usageMetadata;
        if (um) state.usage = normUsage(um.promptTokenCount, (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0));
        const cand = Array.isArray(chunk.candidates) ? chunk.candidates[0] : null;
        if (!cand) return;
        const parts = cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
        for (const p of parts) {
          if (!p || typeof p.text !== 'string' || !p.text) continue;
          if (p.thought === true) addReason(p.text);
          else addContent(p.text);
        }
        if (cand.finishReason) state.finish = String(cand.finishReason).toUpperCase() === 'MAX_TOKENS' ? 'length' : 'stop';
        return;
      }

      if (provider === 'responses') {
        const type = String(chunk.type || '');
        if (type === 'error' || type === 'response.failed') {
          const err = chunk.error || (chunk.response && chunk.response.error) || chunk.message || chunk;
          throw gatewayError(err);
        }
        if (type === 'response.created' || type === 'response.in_progress' || type === 'response.completed' || type === 'response.incomplete') {
          const r = chunk.response || {};
          if (r.model) state.model = r.model;
          if (r.usage) state.usage = normUsage(r.usage.input_tokens, r.usage.output_tokens);
          if (type === 'response.completed') state.finish = 'stop';
          if (type === 'response.incomplete') {
            const why = r.incomplete_details && r.incomplete_details.reason;
            state.finish = why === 'max_output_tokens' ? 'length' : 'stop';
          }
          return;
        }
        if (type === 'response.output_text.delta') { addContent(chunk.delta || ''); return; }
        if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') { addReason(chunk.delta || ''); return; }
        return;
      }

      // OpenAI-compatible Chat Completions chunk
      if (chunk.error) throw gatewayError(chunk.error);
      if (typeof chunk.model === 'string' && chunk.model) state.model = chunk.model;
      if (chunk.usage) state.usage = chunk.usage;
      const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : null;
      if (!choice) return;
      const delta = choice.delta && typeof choice.delta === 'object' ? choice.delta : {};
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) addReason(delta.reasoning_content);
      else if (typeof delta.reasoning === 'string' && delta.reasoning) addReason(delta.reasoning);
      if (typeof delta.content === 'string' && delta.content) addContent(delta.content);
      if (choice.finish_reason) state.finish = choice.finish_reason;
    };

    return { state, push };
  }

  // ---------- plain (non-streamed) JSON answers ----------

  function parseJson(provider, json) {
    const out = { content: '', reasoning: '', finish: null, usage: null, model: '' };
    if (!json || typeof json !== 'object') return out;

    if (provider === 'anthropic') {
      out.model = typeof json.model === 'string' ? json.model : '';
      const blocks = Array.isArray(json.content) ? json.content : [];
      for (const b of blocks) {
        if (!b) continue;
        if (b.type === 'text' && typeof b.text === 'string') out.content += b.text;
        else if (b.type === 'thinking' && typeof b.thinking === 'string') out.reasoning += b.thinking;
      }
      out.finish = json.stop_reason ? (json.stop_reason === 'max_tokens' ? 'length' : 'stop') : null;
      if (json.usage) out.usage = normUsage(json.usage.input_tokens, json.usage.output_tokens);
      return out;
    }

    if (provider === 'google') {
      out.model = typeof json.modelVersion === 'string' ? json.modelVersion : '';
      const cand = Array.isArray(json.candidates) ? json.candidates[0] : null;
      const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
      for (const p of parts) {
        if (!p || typeof p.text !== 'string') continue;
        if (p.thought === true) out.reasoning += p.text;
        else out.content += p.text;
      }
      if (cand && cand.finishReason) out.finish = String(cand.finishReason).toUpperCase() === 'MAX_TOKENS' ? 'length' : 'stop';
      const um = json.usageMetadata;
      if (um) out.usage = normUsage(um.promptTokenCount, (um.candidatesTokenCount || 0) + (um.thoughtsTokenCount || 0));
      return out;
    }

    if (provider === 'responses') {
      out.model = typeof json.model === 'string' ? json.model : '';
      if (typeof json.output_text === 'string') out.content = json.output_text;
      const items = Array.isArray(json.output) ? json.output : [];
      for (const it of items) {
        if (!it) continue;
        if (it.type === 'reasoning' && Array.isArray(it.summary)) {
          for (const s of it.summary) if (s && typeof s.text === 'string') out.reasoning += s.text;
        }
        if (it.type === 'message' && Array.isArray(it.content)) {
          for (const c of it.content) if (c && c.type === 'output_text' && typeof c.text === 'string' && !out.content.includes(c.text)) out.content += c.text;
        }
      }
      out.finish = json.status === 'incomplete' ? 'length' : 'stop';
      if (json.usage) out.usage = normUsage(json.usage.input_tokens, json.usage.output_tokens);
      return out;
    }

    // OpenAI-compatible
    const choice = Array.isArray(json.choices) ? json.choices[0] : null;
    const msg = (choice && choice.message) || {};
    out.content = typeof msg.content === 'string' ? msg.content : '';
    out.reasoning = (typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '') || (typeof msg.reasoning === 'string' ? msg.reasoning : '');
    out.finish = (choice && choice.finish_reason) || null;
    out.usage = json.usage || null;
    out.model = typeof json.model === 'string' ? json.model : '';
    return out;
  }

  root.CCProviders = {
    PROVIDERS,
    normalizeProvider,
    providerMeta: (id) => PROVIDERS.find((p) => p.id === id) || PROVIDERS[0],
    buildRequest,
    buildModelsRequest,
    parseModels,
    createStream,
    parseJson,
    errorMessage,
  };
})(typeof window !== 'undefined' ? window : globalThis);
