import { createServer } from 'node:http';
import { readFile, access } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const publicDir = resolve(root, 'public');

// Load local secrets without adding a dependency. Existing shell variables win.
try {
  const envText = await readFile(resolve(root, '.env'), 'utf8');
  for (const line of envText.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  }
} catch {
  // .env is optional for serving the interface.
}

const mimeTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 20_000) throw new Error('请求内容太长，请缩短句子后重试。');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('请求格式有误，请重新提交。'); }
}

function parseJsonContent(content) {
  const cleaned = String(content || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  return JSON.parse(cleaned);
}

function normalizeCandidates(value) {
  const expressions = Array.isArray(value.candidates) ? value.candidates : [];
  const seen = new Set();
  return expressions.map((item) => typeof item === 'string' ? item : item?.expression)
    .map((item) => String(item ?? '').trim())
    .filter((item) => item && !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase()))
    .slice(0, 6);
}

function normalizeAnalysis(raw) {
  const value = typeof raw === 'string' ? parseJsonContent(raw) : raw;
  const list = (input) => Array.isArray(input) ? input.map(String).slice(0, 8) : [];
  return {
    target_meaning: String(value.target_meaning ?? ''),
    part_of_speech: String(value.part_of_speech ?? ''),
    learner_feedback: {
      label: String(value.learner_feedback?.label ?? '结合解释再判断'),
      explanation: String(value.learner_feedback?.explanation ?? ''),
      needs_review: Boolean(value.learner_feedback?.needs_review),
    },
    recommendation: {
      expression: String(value.recommendation?.expression ?? ''),
      reason: String(value.recommendation?.reason ?? ''),
      confidence: String(value.recommendation?.confidence ?? '中'),
    },
    alternatives: Array.isArray(value.alternatives)
      ? value.alternatives.slice(0, 6).map((item) => ({
          expression: String(item.expression ?? ''),
          focus: String(item.focus ?? ''),
          when_to_use: String(item.when_to_use ?? ''),
          context_fit: String(item.context_fit ?? ''),
        })) : [],
    usage_notes: list(value.usage_notes),
    transferable_rule: String(value.transferable_rule ?? ''),
    practice: {
      prompt: String(value.practice?.prompt ?? ''),
      options: list(value.practice?.options).slice(0, 5),
      suggested_answer: String(value.practice?.suggested_answer ?? ''),
      explanation: String(value.practice?.explanation ?? ''),
    },
    caveat: String(value.caveat ?? ''),
  };
}

async function callDeepSeek(systemPrompt, input, maxTokens = 1200) {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    const error = new Error('还没有配置 DeepSeek API 密钥。请检查项目根目录的 .env 文件并重启网站。');
    error.status = 503;
    throw error;
  }
  const baseUrl = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  let upstream;
  try {
    upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: JSON.stringify(input) },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.35,
        max_tokens: maxTokens,
      }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    console.error('DeepSeek request failed:', error.message);
    const failure = new Error('暂时无法连接 DeepSeek，请检查网络后重试。');
    failure.status = 502;
    throw failure;
  }
  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => '');
    console.error(`DeepSeek returned ${upstream.status}:`, detail.slice(0, 500));
    const message = upstream.status === 401 ? 'DeepSeek API 密钥无效或未生效，请检查本地 .env 配置。'
      : upstream.status === 402 ? 'DeepSeek API 账户额度不足，请检查余额或计费设置。'
        : 'DeepSeek 暂时返回错误，请稍后重试。';
    const failure = new Error(message);
    failure.status = 502;
    throw failure;
  }
  const payload = await upstream.json();
  const content = payload.choices?.[0]?.message?.content;
  if (!content) throw new Error('AI 返回内容为空，请重试。');
  return { value: parseJsonContent(content), model };
}

const candidatePrompt = `你是 LexiChoice 的中译英候选表达生成器。根据中文句子、目标词/短语、必选领域标签和可能提供的上下文，给出 4 个简短英文候选词或短语，供学生先行选择。领域 General 表示用户想了解通用含义或搭配，不代表专业语域。候选应有可比较的侧重点，尽量都是在某些语境下成立的真实表达；允许其中有一个在当前语境中较弱，但不要故意放入荒谬选项。候选仅列表达本身，不提供释义、不排序、不标最佳答案、不暗示正确项。词性由语境决定，不要限定动词。只输出 JSON：{"candidates":["..."]}。`;

async function getCandidates(req, res) {
  let input;
  try { input = await readJson(req); } catch (error) { return sendJson(res, 400, { error: error.message }); }
  const sentence = String(input.sentence ?? '').trim();
  const target = String(input.target ?? '').trim();
  const domain = String(input.domain ?? '').trim();
  const context = String(input.context ?? '').trim();
  if (!sentence || !target) return sendJson(res, 400, { error: '请先填写中文句子和一个目标词或短语。' });
  if (!domain) return sendJson(res, 400, { error: '请选择一个领域，泛用搭配请选择 General。' });
  if (sentence.length > 1_000 || target.length > 100 || context.length > 6_000) return sendJson(res, 400, { error: '句子、目标表达或补充语境超出长度限制，请精简后重试。' });
  try {
    const result = await callDeepSeek(candidatePrompt, { Chinese_sentence: sentence, target_word_or_phrase: target, domain_tag: domain, additional_context: context || '未提供' }, 450);
    const candidates = normalizeCandidates(result.value);
    if (candidates.length < 2) throw new Error('AI 没有生成足够的候选表达，请重试。');
    return sendJson(res, 200, { candidates, model: result.model });
  } catch (error) {
    console.error('Candidate generation failed:', error.message);
    return sendJson(res, error.status || 502, { error: error.message || '生成候选表达失败，请重试。' });
  }
}

const analysisPrompt = `你是 LexiChoice 的中译英学习辅导助手。学生已经先自行选择了一个候选表达，并提交了信心程度和可选的选择依据。你的目标是教会学生根据语境判断，而不是只给答案。
请根据 JSON 输入中的原句、领域、目标中文表达、候选表达、学生选择、信心和理由，严格完成以下教学反馈：
1. 解释目标表达在这句中文里的具体含义；按上下文识别词性/短语功能，不能只套词典义。
2. 用一句话回应学生这次选择：说明它在当前语境里是否贴合、是否也是可接受选项，避免把多译法问题判成机械对错。若学生很确定但其选择明显不合适，明确指出差异但保持鼓励。
3. 给出当前语境下的 best fit 推荐；推荐要明确但不宣称绝对唯一，并结合句子和领域给出理由。比较输入中的候选，不要凭空改变候选集；必要时可指出候选外更自然的表达，但须标注。
4. 说明各候选分别突出什么，以及何时适用。按词类调整分析：动词可看论元/搭配，名词可看所指/可数性/搭配，形容词可看程度/修饰对象，介词可看关系/支配结构，短语可看固定搭配/语域。只讲本题相关维度，不要堆术语。
5. 解释当前句中的搭配、语域、语法或表达目的如何影响选择。领域标签为必填场景，其中 General 表示通用学习/常见搭配需求；补充上下文如有则一起使用。不要编造频率数据，不要把倾向说成绝对规则。领域标签辅助理解，完整句子及补充上下文是主要依据。
6. 总结一个可迁移的判断方法，必须是学生下次能问自己的具体问题或步骤，不是重复候选词释义，也不是“中文 X 永远译成 Y”。
7. 生成一个不同语境的简短选择题，包含 3 个选项，答案和解析一起返回给前端，但前端会先隐藏答案，等学生作答后才展示。
中文输出，具体、自然、适合英语学习者。仅返回合法 JSON，不要 Markdown 代码围栏。字段：
{"target_meaning":"...","part_of_speech":"...","learner_feedback":{"label":"贴合/可用但侧重点不同/建议重新考虑等自然短语","explanation":"...","needs_review":true},"recommendation":{"expression":"...","reason":"...","confidence":"高/中/低"},"alternatives":[{"expression":"...","focus":"...","when_to_use":"...","context_fit":"在当前句里的适配说明"}],"usage_notes":["..."],"transferable_rule":"...","practice":{"prompt":"...","options":["...","...","..."],"suggested_answer":"...","explanation":"..."},"caveat":"..."}。needs_review 仅当学生信心低/猜测，或当前选择确有值得回看的差异时为 true。`;

function normalizeReasonTags(input) {
  if (!Array.isArray(input)) return [];
  return input.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 5);
}

async function analyze(req, res) {
  let input;
  try { input = await readJson(req); } catch (error) { return sendJson(res, 400, { error: error.message }); }
  const sentence = String(input.sentence ?? '').trim();
  const target = String(input.target ?? '').trim();
  const domain = String(input.domain ?? '暂不指定领域').trim();
  const context = String(input.context ?? '').trim();
  const confidence = String(input.confidence ?? '').trim();
  const chosen = String(input.chosen ?? '').trim();
  const candidates = Array.isArray(input.candidates) ? input.candidates.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 7) : [];
  const reasons = normalizeReasonTags(input.reasons);
  if (!sentence || !target || !chosen || !confidence || !domain) return sendJson(res, 400, { error: '请完成句子、领域标签、目标表达、候选选择和信心标记。' });
  if (sentence.length > 1_000 || target.length > 100 || context.length > 6_000 || candidates.length < 2) return sendJson(res, 400, { error: '输入不完整或超出长度限制，请重新检查。' });
  if (!candidates.some((item) => item.toLowerCase() === chosen.toLowerCase())) return sendJson(res, 400, { error: '所选表达不在候选列表中，请重新选择。' });
  try {
    const result = await callDeepSeek(analysisPrompt, {
      Chinese_sentence: sentence,
      target_word_or_phrase: target,
      domain_tag: domain,
      additional_context: context || '未提供；请不要推测文章前后文。',
      candidate_expressions: candidates,
      learner_choice: chosen,
      learner_confidence: confidence,
      learner_reason_tags: reasons,
    }, 1800);
    return sendJson(res, 200, { analysis: normalizeAnalysis(result.value), model: result.model });
  } catch (error) {
    console.error('Analysis failed:', error.message);
    return sendJson(res, error.status || 502, { error: error.message || '分析失败，请重试。' });
  }
}

async function makePractice(req, res) {
  let input;
  try { input = await readJson(req); } catch (error) { return sendJson(res, 400, { error: error.message }); }
  const target = String(input.target ?? '').trim();
  const rule = String(input.transferable_rule ?? '').trim();
  const domain = String(input.domain ?? '暂不指定领域').trim();
  const context = String(input.context ?? '').trim();
  if (!target || !rule) return sendJson(res, 400, { error: '缺少练习主题或判断方法。' });
  const prompt = `你是 LexiChoice 的中译英迁移练习设计助手。围绕学生正在学习的目标表达“${target}”以及判断方法“${rule}”，设计一道全新的短句选择题。语境领域参考：${domain}。原练习的补充上下文为：${context || '未提供'}。要测试规则迁移，不要重复上一题句子。给出一个带有明确语境线索的句子和 3 个都看起来可能的英文候选，避免荒谬干扰项；明确参考答案并用简短中文解释选择依据。注意翻译可有多种表达，解释要限定在本题语境。只输出 JSON：{"prompt":"...","options":["...","...","..."],"suggested_answer":"...","explanation":"..."}`;
  try {
    const result = await callDeepSeek(prompt, { task: '生成一道新的迁移练习' }, 500);
    const value = result.value;
    const practice = {
      prompt: String(value.prompt ?? ''),
      options: Array.isArray(value.options) ? value.options.map(String).slice(0, 5) : [],
      suggested_answer: String(value.suggested_answer ?? ''),
      explanation: String(value.explanation ?? ''),
    };
    if (!practice.prompt || !practice.options.length || !practice.suggested_answer) throw new Error('练习题内容不完整。');
    return sendJson(res, 200, { practice, model: result.model });
  } catch (error) {
    console.error('Practice generation failed:', error.message);
    return sendJson(res, error.status || 502, { error: error.message || '暂时无法生成新练习。' });
  }
}

async function makeReviewQuestion(req, res) {
  let input;
  try { input = await readJson(req); } catch (error) { return sendJson(res, 400, { error: error.message }); }
  const target = String(input.target ?? '').trim();
  const domain = String(input.domain ?? '').trim();
  const context = String(input.context ?? '').trim();
  const originalSentence = String(input.original_sentence ?? '').trim();
  const transferableRule = String(input.transferable_rule ?? '').trim();
  if (!target || !domain || !originalSentence) return sendJson(res, 400, { error: '复习题缺少目标表达、领域或原句。' });
  const prompt = `你是 LexiChoice 的间隔复习题设计助手。为用户设计一道新的中译英选词题，检验能否把判断方法迁移到新语境。目标词/短语：${target}。必选领域：${domain}。首次练习原句：${originalSentence}。首次补充上下文：${context || '未提供'}。学生首次选择：${input.first_choice || '未记录'}，信心：${input.first_confidence || '未记录'}，理由：${Array.isArray(input.first_reasons) ? input.first_reasons.join('、') : '未记录'}。过去复习轨迹：${JSON.stringify(input.prior_history || [])}。首次学到的判断方法：${transferableRule || '根据语义重点、搭配、语气结合语境判断'}。
生成全新中文语境，不能复用或只改写原句；明确具体使用场景/前后文，让某个候选更贴合，但其他选项应是合理表达而非荒谬干扰项。目标仍围绕同一个中文词/短语，英文候选需贴合其词性/短语功能。额外生成一句与该语境对应的英文句子，并在目标词/短语所在位置精确放入标记 {{BLANK}}，保证候选中的表达填入后句子语法成立且意思通顺。候选项仅显示表达，不要暗示答案。不要给出答案或解释，因为学生要先作答。只返回 JSON：{"context_sentence":"...","context_note":"...","english_cloze_sentence":"... {{BLANK}} ...","options":["...","...","...","..."],"task_hint":"简短提示用户观察什么，不泄露答案"}`;
  try {
    const result = await callDeepSeek(prompt, { task: 'generate contextual spaced-retrieval question' }, 700);
    const q = result.value;
    const question = {
      context_sentence: String(q.context_sentence ?? ''),
      context_note: String(q.context_note ?? ''),
      english_cloze_sentence: String(q.english_cloze_sentence ?? ''),
      options: Array.isArray(q.options) ? q.options.map(String).slice(0, 5) : [],
      task_hint: String(q.task_hint ?? ''),
    };
    if (!question.context_sentence || !question.english_cloze_sentence.includes('{{BLANK}}') || question.options.length < 2) throw new Error('复习题内容不完整，请重试。');
    question.options = question.options.sort(() => Math.random() - 0.5);
    return sendJson(res, 200, { question, model: result.model });
  } catch (error) {
    console.error('Review question generation failed:', error.message);
    return sendJson(res, error.status || 502, { error: error.message || '暂时无法生成复习题。' });
  }
}

async function reviewFeedback(req, res) {
  let input;
  try { input = await readJson(req); } catch (error) { return sendJson(res, 400, { error: error.message }); }
  const question = input.question || {};
  const domain = String(input.domain ?? '').trim();
  const chosen = String(input.current_choice ?? '').trim();
  const confidence = String(input.current_confidence ?? '').trim();
  if (!domain || !chosen || !confidence || !question.context_sentence) return sendJson(res, 400, { error: '请先提交复习题选择和把握程度。' });
  const prompt = `你是 LexiChoice 的复习反馈教练。请根据用户首次学习记录与本次在新语境中的表现，给出简短、具体、鼓励自主判断的反馈。必选领域：${domain}。
首次记录：原句=${input.original_sentence}；补充上下文=${input.original_context || '未提供'}；目标词/短语=${input.target}；第一次选择=${input.first_choice}；第一次信心=${input.first_confidence}；第一次选择依据=${JSON.stringify(input.first_reasons || [])}；第一次 AI 推荐=${input.first_recommendation || '未记录'}；第一次反馈=${input.first_feedback || '无'}；第一次可迁移判断方法=${input.transferable_rule || '无'}。过去复习轨迹=${JSON.stringify(input.prior_history || [])}。
本次新题：中文句子=${question.context_sentence}；额外语境=${question.context_note || '无'}；英文填空句=${question.english_cloze_sentence || '未提供'}；候选=${JSON.stringify(question.options || [])}；用户选择=${chosen}；信心=${confidence}。
任务：1) 指出新语境里真正影响选词的线索。2) 解释用户本次选项在此语境的适配度；不能只因不同于之前答案就判错，也要承认语义上可接受的其他译法。3) 结合首次和本次的选择/信心，分析用户是否从词义猜测转向注意语境、或者仍需练习的具体点；不要编造学习进步。4) 给一个下一次可复用的短判断步骤。5) 给一个明确的复习建议字段：若选择明显不适配，或虽选到可接受表达但信心是“我在猜/不太确定”，needs_more_practice=true；如果本次选择与新语境匹配且把握较高，false。判定依据需考虑语义，不要机械要求必须等于某个唯一参考答案。
只输出合法 JSON，不要 markdown：{"feedback_title":"...","context_clue":"...","choice_fit":"...","learning_change":"...","next_time_method":"...","needs_more_practice":true,"acceptable_choice":true,"short_rule_to_revisit":"..."}`;
  try {
    const result = await callDeepSeek(prompt, { task: 'compare first and spaced retrieval attempt' }, 900);
    const v = result.value;
    const feedback = {
      feedback_title: String(v.feedback_title ?? ''), context_clue: String(v.context_clue ?? ''), choice_fit: String(v.choice_fit ?? ''),
      learning_change: String(v.learning_change ?? ''), next_time_method: String(v.next_time_method ?? ''),
      needs_more_practice: Boolean(v.needs_more_practice), acceptable_choice: Boolean(v.acceptable_choice),
      short_rule_to_revisit: String(v.short_rule_to_revisit ?? ''),
    };
    return sendJson(res, 200, { feedback, model: result.model });
  } catch (error) {
    console.error('Review feedback failed:', error.message);
    return sendJson(res, error.status || 502, { error: error.message || '暂时无法生成复习反馈。' });
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && url.pathname === '/api/candidates') return getCandidates(req, res);
  if (req.method === 'POST' && url.pathname === '/api/analyze') return analyze(req, res);
  if (req.method === 'POST' && url.pathname === '/api/practice') return makePractice(req, res);
  if (req.method === 'POST' && url.pathname === '/api/review-question') return makeReviewQuestion(req, res);
  if (req.method === 'POST' && url.pathname === '/api/review-feedback') return reviewFeedback(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: '不支持的请求方式。' });

  let pathname;
  try { pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); }
  catch { res.writeHead(400); return res.end('Bad request'); }
  const filePath = resolve(publicDir, `.${pathname}`);
  if (filePath !== publicDir && !filePath.startsWith(publicDir + sep)) { res.writeHead(403); return res.end('Forbidden'); }
  try {
    await access(filePath);
    const body = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': mimeTypes[extname(filePath)] || 'application/octet-stream' });
    return req.method === 'HEAD' ? res.end() : res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }
});

const port = Number(process.env.PORT || 3000);
server.listen(port, () => console.log(`LexiChoice is running at http://localhost:${port}`));

// Cloudflare Workers uses the Node.js HTTP compatibility layer to serve API routes.
export { server };
