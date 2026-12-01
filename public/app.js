const $ = (selector) => document.querySelector(selector);
const sentenceField = $('#sentence');
const targetField = $('#target');
const domainField = $('#domain');
const contextField = $('#context');
const generateButton = $('#generate-button');
const analyzeButton = $('#analyze-button');
const choicePanel = $('#choice-panel');
const candidateList = $('#candidate-list');
const customCandidate = $('#custom-candidate');
const emptyState = $('#empty-state');
const loadingState = $('#loading-state');
const errorState = $('#error-state');
const result = $('#analysis-result');
const resultPanel = $('#result-panel');
const profileStorageKey = 'lexichoice-profiles-v1';
const legacyStorageKey = 'lexichoice-review-v1';
let profileStore = loadProfileStore();
let activeProfile = null;
let currentCandidates = [];
let loadingMessage = '';
let activeReviewTab = 'new';
let activeReviewRecordId = null;
let reviewQuestion = null;
let welcomeStage = 0;
let tutorialQuizChoice = '';
let tutorialQuizAnswered = false;
let tutorialReviewChoice = '';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function appendHighlighted(node, text, terms = [], highlightClass = 'key-highlight') {
  const cleanTerms = [...new Set(terms.map((term) => String(term || '').trim()).filter((term) => term.length > 1))]
    .sort((a, b) => b.length - a.length);
  if (!cleanTerms.length) { node.textContent = text; return; }
  const pattern = new RegExp(`(${cleanTerms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'giu');
  let cursor = 0;
  for (const match of String(text).matchAll(pattern)) {
    if (match.index > cursor) node.append(document.createTextNode(String(text).slice(cursor, match.index)));
    node.append(element('mark', highlightClass, match[0]));
    cursor = match.index + match[0].length;
  }
  if (cursor < String(text).length) node.append(document.createTextNode(String(text).slice(cursor)));
}

function appendReviewHighlights(node, text, record, current) {
  const highlights = [
    { term: current.question?.recommendation?.expression || record.analysis?.recommendation?.expression, className: 'review-highlight-recommendation' },
    { term: current.choice, className: 'review-highlight-current' },
    { term: record.chosen, className: 'review-highlight-first' },
    { term: record.target, className: 'review-highlight-target' },
  ].map((item) => ({ ...item, term: String(item.term || '').trim() }))
    .filter(({ term }) => term.length > 1)
    .sort((a, b) => b.term.length - a.term.length);
  const pattern = highlights.length
    ? new RegExp(`(${highlights.map(({ term }) => [...term].map((char) => '.*+?^${}()|[]\\'.includes(char) ? `\\${char}` : char).join('')).join('|')})`, 'giu')
    : null;
  const source = String(text || '');
  if (!pattern) { node.textContent = source; return; }
  let cursor = 0;
  for (const match of source.matchAll(pattern)) {
    if (match.index > cursor) node.append(document.createTextNode(source.slice(cursor, match.index)));
    const matched = match[0];
    const item = highlights.find(({ term }) => term.toLocaleLowerCase() === matched.toLocaleLowerCase());
    node.append(element('mark', item?.className || 'review-highlight-target', matched));
    cursor = match.index + matched.length;
  }
  if (cursor < source.length) node.append(document.createTextNode(source.slice(cursor)));
}

function newId() {
  return globalThis.crypto?.randomUUID?.() || `profile-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function loadProfileStore() {
  try {
    const stored = JSON.parse(localStorage.getItem(profileStorageKey) || 'null');
    if (stored && Array.isArray(stored.profiles)) return stored;
  } catch { /* Ignore an invalid local profile cache and rebuild it. */ }
  let legacy = [];
  try {
    const parsedLegacy = JSON.parse(localStorage.getItem(legacyStorageKey) || '[]');
    if (Array.isArray(parsedLegacy)) legacy = parsedLegacy;
  } catch { /* Legacy data is optional. */ }
  const profiles = legacy.length ? [{
    id: newId(),
    nickname: '旧版练习记录',
    createdAt: Date.now(),
    records: legacy.map((item) => ({
      id: newId(), sentence: item.sentence || '', target: item.target || '', domain: item.domain || 'General',
      chosen: item.chosen || '', confidence: item.confidence || '不太确定', reasons: [], candidates: [], analysis: null,
      status: 'new', reason: item.reason || '旧版记录需重新补全', createdAt: item.createdAt || Date.now(), reviewCount: 0, dueAt: Date.now(),
    })),
  }] : [];
  return { profiles, activeProfileId: null };
}

function persistProfiles() {
  try { localStorage.setItem(profileStorageKey, JSON.stringify(profileStore)); }
  catch { showProfileError('本机存储不可用，无法保存档案。请检查浏览器存储设置。'); }
}

function showProfileError(message = '') {
  const error = $('#profile-error');
  error.textContent = message;
  error.hidden = !message;
}

function renderProfileGate() {
  const list = $('#profile-list');
  list.replaceChildren();
  if (!profileStore.profiles.length) {
    list.append(element('p', 'profile-empty', '还没有档案，输入昵称或试试随机昵称吧。'));
  }
  profileStore.profiles.forEach((profile) => {
    const button = element('button', 'profile-card');
    button.type = 'button';
    const info = element('span', 'profile-card-info');
    info.append(element('strong', '', profile.nickname));
    const outstanding = (profile.records || []).filter((record) => !['mastered', 'archived'].includes(record.status) || Number(record.dueAt) <= Date.now()).length;
    info.append(element('small', '', `${outstanding} 条待复习记录 · 本机档案`));
      button.append(info, element('span', 'profile-arrow', '›'));
    button.addEventListener('click', () => enterProfile(profile.id));
    list.append(button);
  });
}

function enterProfile(profileId) {
  activeProfile = profileStore.profiles.find((profile) => profile.id === profileId) || null;
  if (!activeProfile) return;
  profileStore.activeProfileId = profileId;
  persistProfiles();
  activeReviewTab = 'new';
  currentCandidates = [];
  sentenceField.value = '';
  targetField.value = '';
  domainField.value = '';
  contextField.value = '';
  document.querySelectorAll('input[name="confidence"],input[name="reason"]').forEach((input) => { input.checked = false; });
  choicePanel.hidden = true;
  $('#review-session').hidden = true;
  activeReviewRecordId = null;
  reviewQuestion = null;
  $('#profile-gate').hidden = true;
  $('#app-shell').hidden = false;
  $('#switch-profile').hidden = false;
  $('#active-profile-name').textContent = activeProfile.nickname;
  setFlow(1);
  renderReviewList();
  setResultView('empty');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (activeProfile.tutorialSeen === false) $('#welcome-dialog').showModal();
  else if (activeProfile.tutorialSeen === undefined) {
    // Existing profiles have already used the app; only newly created profiles get the tour.
    activeProfile.tutorialSeen = true;
    persistProfiles();
  }
}

function getActiveRecords() {
  if (!activeProfile) return [];
  if (!Array.isArray(activeProfile.records)) activeProfile.records = [];
  return activeProfile.records;
}

function persistActiveProfile() {
  persistProfiles();
  renderReviewList();
}

function setResultView(view, message = '') {
  emptyState.hidden = view !== 'empty';
  loadingState.hidden = view !== 'loading';
  errorState.hidden = view !== 'error';
  result.hidden = view !== 'result';
  if (message) errorState.textContent = message;
  if (view === 'loading') loadingState.querySelector('p').textContent = loadingMessage;
}

function setFlow(step) {
  document.querySelectorAll('.flow-item').forEach((item) => {
    const n = Number(item.dataset.flow);
    item.classList.toggle('active', n === step);
    item.classList.toggle('done', n < step);
  });
}

function busy(button, state, label) {
  button.disabled = state;
  const first = button.querySelector('span:first-child');
  if (!first) return;
  if (state) {
    button.dataset.originalLabel = first.textContent;
    first.textContent = label;
  } else first.textContent = button.dataset.originalLabel || label;
}

async function postJson(path, data) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || '请求失败，请稍后重试。');
  return payload;
}

function getStudyInput() {
  return { sentence: sentenceField.value.trim(), target: targetField.value.trim(), domain: domainField.value, context: contextField.value.trim() };
}

function renderCandidatesInto(container, candidates, radioName, selected = '') {
  const grid = element('div', 'review-choice-grid');
  candidates.forEach((candidate, index) => {
    const label = element('label', 'review-choice');
    const input = document.createElement('input');
    input.type = 'radio'; input.name = radioName; input.value = candidate; input.required = true; input.checked = candidate === selected;
    label.append(input, element('span', '', candidate));
    grid.append(label);
  });
  container.append(grid);
}

function renderCandidates(selected = '') {
  const legend = candidateList.querySelector('legend');
  candidateList.replaceChildren(legend);
  const choices = element('div', 'candidate-options');
  currentCandidates.forEach((candidate) => {
    const label = element('label', 'candidate-option');
    const input = document.createElement('input');
    input.type = 'radio'; input.name = 'candidate'; input.value = candidate; input.required = true; input.checked = candidate === selected;
    input.addEventListener('change', () => setFlow(2));
    label.append(input, element('span', '', candidate));
    choices.append(label);
  });
  candidateList.append(choices);
}

function setRandomOrder(items) {
  return items.map((item) => ({ item, sort: Math.random() })).sort((a, b) => a.sort - b.sort).map(({ item }) => item);
}

function reviewBucket(record) {
  if (record.status === 'forgotten') return 'forgotten';
  if (record.status === 'stuck') return 'stuck';
  if (record.status === 'scheduled') {
    if (Number(record.dueAt) <= Date.now()) return 'new';
    return (record.successStreak || 0) >= 2 ? 'mastered' : 'new';
  }
  if (record.status === 'mastered') return Number(record.dueAt) <= Date.now() ? 'new' : 'mastered';
  if (record.status === 'archived') return 'mastered';
  return 'new';
}

function reviewIsDue(record) {
  return !['stuck', 'forgotten', 'archived'].includes(record.status) && Number(record.dueAt) <= Date.now();
}

function renderReviewList() {
  const allRecords = getActiveRecords();
  const buckets = {
    new: allRecords.filter((record) => reviewBucket(record) === 'new'),
    stuck: allRecords.filter((record) => reviewBucket(record) === 'stuck'),
    forgotten: allRecords.filter((record) => reviewBucket(record) === 'forgotten'),
    mastered: allRecords.filter((record) => reviewBucket(record) === 'mastered'),
  };
  $('#count-new').textContent = String(buckets.new.length);
  $('#count-stuck').textContent = String(buckets.stuck.length);
  $('#count-forgotten').textContent = String(buckets.forgotten.length);
  $('#count-mastered').textContent = String(buckets.mastered.length);
  const total = Object.values(buckets).reduce((sum, items) => sum + items.length, 0);
  $('#review-count').textContent = String(total);
  const key = activeReviewTab;
  const records = [...(buckets[key] || [])];
  const list = $('#review-list');
  list.replaceChildren();
  if (!records.length) {
    const empty = {
      new: '新加入的词语和已经到复习时间的内容都在这里。', stuck: '多次练习仍容易选错或拿不准的词，会出现在这里。',
      forgotten: '暂时没有“学过又忘”的记录。', mastered: '连续在新语境中选对且有把握的表达，会安排在这里。',
    };
    list.append(element('p', 'review-empty', empty[key]));
    return;
  }
  records.sort((a, b) => {
    const aDue = reviewIsDue(a);
    const bDue = reviewIsDue(b);
    return Number(bDue) - Number(aDue) || (a.dueAt || a.createdAt) - (b.dueAt || b.createdAt);
  }).slice(0, 16).forEach((record) => {
    const row = element('button', 'review-record');
    row.type = 'button';
    row.setAttribute('aria-label', `开始复习：${record.target}，${record.sentence}`);
    const top = element('div', 'review-record-top');
    const sublabel = record.status === 'mastered' || record.status === 'archived' ? '已掌握' : record.reviewCount === 0 ? '新学' : record.status === 'forgotten' ? '又忘了' : record.status === 'stuck' ? '常卡住' : record.status === 'scheduled' ? '间隔复习' : `复习 ${record.reviewCount} 次`;
    top.append(element('strong', '', `${record.target} · ${sublabel}`));
    const isDue = reviewIsDue(record);
    const scheduleLabel = isDue ? '该复习了' : record.dueAt && record.dueAt > Date.now() ? `约 ${Math.ceil((record.dueAt - Date.now()) / 86400000)} 天后` : record.confidence || '待复习';
    top.append(element('span', `review-mark${isDue ? ' due-now' : ''}`, scheduleLabel));
    row.append(top, element('p', '', record.sentence));
    row.addEventListener('click', () => openReview(record.id));
    list.append(row);
  });
}

function renderReviewRightIntro(record, question) {
  result.replaceChildren();
  const top = element('div', 'analysis-topline');
  top.append(element('p', 'result-kicker', 'YOUR ANALYSIS SPACE'), element('span', 'tag', record.domain));
  result.append(top, element('div', 'review-welcome-icon', '👀'));
  result.append(element('h2', 'review-right-title', '让我们来看看分析结果吧'));
  result.append(element('p', 'review-wait-copy', '先在左侧读懂新语境，把英文句子里的空缺补完整。选好表达并标记把握程度后提交。'));
  result.append(element('p', 'review-wait-note', '提交后，我会结合这次的语境线索、你的首次选择和过往练习，看看你的判断发生了什么变化。'));
  result.append(element('p', 'review-wait-hint', '黄色提示可以帮你想起判断方法，但答案要由你自己选。'));
}

function appendClozeSentence(node, sentence) {
  const marker = '{{BLANK}}';
  const parts = String(sentence || '').split(marker);
  if (parts.length < 2) { node.textContent = sentence || '英文填空句暂不可用。'; return; }
  node.append(document.createTextNode(parts[0]));
  node.append(element('span', 'english-cloze-blank', '＿＿＿＿＿'));
  node.append(document.createTextNode(parts.slice(1).join(marker)));
}

function renderReviewFeedback(record, current, feedback) {
  result.replaceChildren();
  const top = element('div', 'analysis-topline');
  top.append(element('p', 'result-kicker', 'REVIEW FEEDBACK'), element('span', 'tag', record.domain));
  result.append(top, element('h2', 'review-right-title', feedback.feedback_title || '看看这次判断透露了什么'));
  const source = element('section', 'review-source-card');
  source.append(element('h3', '', '这次的新语境'));
  const sourceContext = element('p', 'analysis-copy');
  appendReviewHighlights(sourceContext, current.question?.context_sentence || '', record, current);
  source.append(sourceContext);
  if (current.question?.context_note) {
    const note = element('p', 'review-context-note');
    appendReviewHighlights(note, current.question.context_note, record, current);
    source.append(note);
  }
  source.append(element('h4', '', '你刚才补出的英文表达'));
  const filled = element('p', 'review-english-cloze filled');
  const template = String(current.question?.english_cloze_sentence || '');
  const markerParts = template.split('{{BLANK}}');
  if (markerParts.length > 1) {
    filled.append(document.createTextNode(markerParts[0]));
    filled.append(element('mark', 'review-answer-highlight', current.choice));
    filled.append(document.createTextNode(markerParts.slice(1).join('{{BLANK}}')));
  } else filled.textContent = current.choice;
  source.append(filled);
  result.append(source);
  const legend = element('p', 'review-highlight-legend');
  legend.append(element('span', 'legend-target', '目标表达'), element('span', 'legend-first', '第一次选择'), element('span', 'legend-current', '本次选择'));
  result.append(legend);
  const sections = [
    ['新语境里的关键线索', feedback.context_clue],
    ['这次的选择合适吗？', feedback.choice_fit],
    ['和上次相比，有什么变化？', feedback.learning_change],
    ['下次可以怎么判断？', feedback.next_time_method],
  ];
  sections.forEach(([title, copy]) => {
    if (!copy) return;
    const section = element('section', 'review-feedback-section');
    section.append(element('h3', '', title));
    const paragraph = element('p', 'analysis-copy');
    appendReviewHighlights(paragraph, copy, record, current);
    section.append(paragraph);
    result.append(section);
  });
  const original = element('section', 'review-history-compare');
  original.append(element('h3', '', '你的两次作答记录'));
  const first = element('p', 'review-choice-line');
  first.append(element('span', 'review-choice-label', '第一次'), element('strong', 'review-choice-pill previous', record.chosen), element('span', 'review-confidence-pill', record.confidence || '未标信心'));
  const latest = element('p', 'review-choice-line');
  latest.append(element('span', 'review-choice-label', '这一次'), element('strong', 'review-choice-pill current', current.choice), element('span', 'review-confidence-pill', current.confidence));
  original.append(first, latest);
  result.append(original);
  const nextDate = record.dueAt ? new Date(record.dueAt).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }) : '';
  result.append(element('p', 'review-schedule-note', feedback.needs_more_practice || current.confidence !== '比较确定'
    ? `这次还有值得巩固的地方，约 1 天后再出现。${nextDate ? `下次复习：${nextDate}。` : ''}`
    : `这次在新语境中判断贴合且把握较高，系统会逐渐拉长复习间隔。下次复习：${nextDate}。`));
  if (feedback.needs_more_practice) {
    const method = element('section', 'review-method');
    method.append(element('h3', '', '要不要回看判断方法？'));
    const showRule = element('button', 'review-method-button', '展开上次学到的判断方法');
    showRule.type = 'button';
    const rule = element('p', 'analysis-copy', feedback.short_rule_to_revisit || record.analysis?.transferable_rule || '先确认这句话要表达的重点，再看候选词在搭配和语气上是否适合。');
    rule.hidden = true;
    showRule.addEventListener('click', () => { rule.hidden = !rule.hidden; showRule.textContent = rule.hidden ? '展开上次学到的判断方法' : '收起判断方法'; });
    method.append(showRule, rule);
    const retry = element('button', 'review-retry-button', '换个语境再练一次');
    retry.type = 'button';
    retry.addEventListener('click', () => openReview(record.id));
    method.append(retry);
    result.append(method);
  }
  result.append(element('p', 'caveat', '系统会根据多次跨语境表现安排间隔复习；单次答对不会立即视为彻底掌握。'));
  result.append(element('button', 'new-exercise', '返回复习列表'));
  result.querySelector('.new-exercise').addEventListener('click', () => {
    $('#review-session').hidden = true; $('#review-session').replaceChildren(); activeReviewRecordId = null; reviewQuestion = null;
    renderReviewList(); setResultView('empty');
  });
  setResultView('result');
  resultPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function openReview(recordId) {
  const record = getActiveRecords().find((item) => item.id === recordId);
  if (!record) return;
  activeReviewRecordId = recordId;
  const session = $('#review-session');
  session.replaceChildren(element('p', 'eyebrow', 'RETRIEVAL PRACTICE'), element('h3', '', '正在准备一道带语境的新题…'));
  session.hidden = false;
  setFlow(4);
  loadingMessage = '根据你的首次选择、信心和练习领域，生成新的语境挑战。';
  setResultView('loading');
  session.scrollIntoView({ behavior: 'smooth', block: 'center' });
  try {
    const payload = await postJson('/api/review-question', {
      original_sentence: record.sentence,
      original_context: record.context || '',
      target: record.target,
      domain: record.domain || 'General',
      first_choice: record.chosen,
      first_confidence: record.confidence,
      first_reasons: record.reasons || [],
      prior_history: record.history || [],
      transferable_rule: record.analysis?.transferable_rule || '',
    });
    reviewQuestion = payload.question;
    renderReviewRightIntro(record, reviewQuestion);
    setResultView('result');
    session.replaceChildren();
    session.append(element('p', 'eyebrow', 'NEW CONTEXT'));
    session.append(element('p', 'review-context', reviewQuestion.context_sentence));
    if (reviewQuestion.context_note) session.append(element('p', 'review-context-note', reviewQuestion.context_note));
    session.append(element('p', 'review-english-label', '把英文句子补完整'));
    const cloze = element('p', 'review-english-cloze');
    appendClozeSentence(cloze, reviewQuestion.english_cloze_sentence);
    session.append(cloze);
    session.append(element('p', 'review-target-line', `目标表达：${record.target}`));
    if (reviewQuestion.task_hint) session.append(element('p', 'review-task-hint', reviewQuestion.task_hint));
    const fieldset = element('fieldset', 'review-choices');
    fieldset.append(element('legend', '', '这次你会怎么选？'));
    renderCandidatesInto(fieldset, reviewQuestion.options, 'review-candidate');
    session.append(fieldset);
    const confidenceLine = element('p', 'review-confidence-label', '这次有多确定？');
    session.append(confidenceLine);
    const confidence = element('div', 'review-confidence');
    ['我在猜', '不太确定', '比较确定'].forEach((choice) => {
      const label = element('label', ''); const input = document.createElement('input');
      input.type = 'radio'; input.name = 'review-confidence'; input.value = choice;
      label.append(input, element('span', '', choice)); confidence.append(label);
    });
    session.append(confidence);
    const submit = element('button', 'review-submit-button', '提交这次复习');
    submit.type = 'button';
    submit.addEventListener('click', () => submitReview(record, submit));
    session.append(submit);
  } catch (error) {
    session.replaceChildren(element('p', 'review-error', error.message || '复习题加载失败。'));
    const retry = element('button', 'review-method-button', '重试'); retry.type = 'button'; retry.addEventListener('click', () => openReview(recordId));
    session.append(retry);
    setResultView('error', error.message || '复习题加载失败。');
  }
}

async function submitReview(record, submit) {
  const choice = $('#review-session input[name="review-candidate"]:checked')?.value;
  const confidence = $('#review-session input[name="review-confidence"]:checked')?.value;
  if (!choice || !confidence) {
    const message = element('p', 'review-validation', !choice ? '请选择一个表达。' : '请标记这次的把握程度。');
    $('#review-session').querySelector('.review-validation')?.remove();
    $('#review-session').append(message);
    return;
  }
  submit.disabled = true; submit.textContent = '正在分析这次表现…';
  loadingMessage = '对照新语境、首次选择和信心标记，生成针对性的复习反馈。'; setResultView('loading');
  const current = { choice, confidence };
  try {
    const payload = await postJson('/api/review-feedback', {
      target: record.target, domain: record.domain || 'General',
      original_sentence: record.sentence, original_context: record.context || '',
      first_choice: record.chosen, first_confidence: record.confidence, first_reasons: record.reasons || [],
      prior_history: record.history || [],
      first_recommendation: record.analysis?.recommendation?.expression || '',
      first_feedback: record.analysis?.learner_feedback?.explanation || '',
      transferable_rule: record.analysis?.transferable_rule || '',
      question: reviewQuestion, current_choice: choice, current_confidence: confidence,
    });
    const feedback = payload.feedback;
    const now = Date.now();
    record.reviewCount = (record.reviewCount || 0) + 1;
    record.lastReviewedAt = now;
    record.lastReview = { choice, confidence, feedback, question: reviewQuestion, at: now };
    record.history = Array.isArray(record.history) ? record.history : [];
    record.history.push({ choice, confidence, needsMorePractice: feedback.needs_more_practice, at: now, context: reviewQuestion.context_sentence });
    record.dueAt = computeNextDue(record, feedback, confidence, now);
    record.lastStatus = record.status;
    if (feedback.needs_more_practice || confidence !== '比较确定') {
      record.lapseCount = (record.lapseCount || 0) + 1;
      if (record.everMastered) record.status = 'forgotten';
      else record.status = record.lapseCount >= 2 ? 'stuck' : 'learning';
      record.successStreak = 0;
    } else {
      record.successStreak = (record.successStreak || 0) + 1;
      record.everMastered = true;
      record.status = record.successStreak >= 2 ? 'mastered' : 'scheduled';
      record.lapseCount = Math.max(0, (record.lapseCount || 0) - 1);
    }
    record.lastReviewChoice = choice;
    record.lastReviewConfidence = confidence;
    persistActiveProfile();
  renderReviewFeedback(record, { ...current, question: reviewQuestion }, feedback);
  } catch (error) {
    setResultView('error', error.message || '复习分析失败，请重试。');
    submit.disabled = false; submit.textContent = '提交这次复习';
  }
}

function computeNextDue(record, feedback, confidence, now) {
  if (feedback.needs_more_practice || confidence !== '比较确定') return now + 24 * 60 * 60 * 1000;
  const intervalsDays = [1, 3, 7, 14, 30, 60];
  const index = Math.min(Math.max(0, (record.successStreak || 0)), intervalsDays.length - 1);
  return now + intervalsDays[index] * 24 * 60 * 60 * 1000;
}

function saveForReview(input, chosen, confidence, reasons, candidates, analysis) {
  if (!activeProfile) return;
  const records = getActiveRecords();
  const duplicate = records.find((item) => item.sentence === input.sentence && item.target === input.target && item.chosen === chosen && item.status !== 'archived');
  const item = {
    id: duplicate?.id || newId(),
    sentence: input.sentence, context: input.context || '', target: input.target, domain: input.domain, candidates: [...candidates], chosen,
    confidence, reasons: [...reasons], analysis, status: duplicate?.status || 'new',
    createdAt: duplicate?.createdAt || Date.now(), reviewCount: duplicate?.reviewCount || 0,
    lastReviewedAt: duplicate?.lastReviewedAt || null, dueAt: duplicate?.dueAt || Date.now(),
    successStreak: duplicate?.successStreak || 0, lapseCount: duplicate?.lapseCount || 0,
    everMastered: duplicate?.everMastered || false, history: duplicate?.history || [],
  };
  if (duplicate) Object.assign(duplicate, item);
  else records.unshift(item);
  activeProfile.records = records.slice(0, 40);
  persistActiveProfile();
}

function createPractice(data, input) {
  const practiceData = data.practice || {};
  const box = element('section', 'practice-box');
  box.append(element('h3', '', '换个语境试一试'));
  box.append(element('p', '', practiceData.prompt || '请用刚才的判断方法选择更合适的表达。'));
  const options = element('div', 'practice-options');
  (practiceData.options || []).forEach((option, index) => {
    const label = element('label', 'practice-option');
    const input = document.createElement('input'); input.type = 'radio'; input.name = 'practice-answer'; input.value = option; input.id = `practice-option-${index}`;
    label.append(input, element('span', '', option)); options.append(label);
  });
  box.append(options);
  const check = element('button', 'check-practice', '检查我的选择'); check.type = 'button'; check.disabled = !(practiceData.options || []).length;
  const answer = element('div', 'practice-result'); answer.hidden = true;
  check.addEventListener('click', () => {
    const selected = box.querySelector('input[name="practice-answer"]:checked');
    if (!selected) { answer.hidden = false; answer.replaceChildren(element('p', '', '先选一个表达，再查看解析。')); return; }
    const isMatch = selected.value.trim().toLowerCase() === String(practiceData.suggested_answer || '').trim().toLowerCase();
    answer.hidden = false;
    answer.replaceChildren(
      element('p', '', `${isMatch ? '你的选择与参考答案一致。' : `参考表达：${practiceData.suggested_answer || '—'}`} ${practiceData.explanation || ''}`),
      element('p', '', '语言选择会受完整语境影响；这里的答案是本题语境下的参考。'),
    );
    check.disabled = true;
  });
  box.append(check, answer);
  const next = element('button', 'next-practice-button', '再练一题（继续练习这个选词点）');
  next.type = 'button';
  next.addEventListener('click', async () => {
    next.disabled = true;
    next.textContent = '正在生成新题…';
    try {
      const payload = await postJson('/api/practice', {
        target: input.target,
        domain: input.domain,
        transferable_rule: data.transferable_rule || '根据语境比较近义表达的重点、搭配和语气。',
      });
      const freshCard = createPractice({ ...data, practice: payload.practice }, input);
      freshCard.classList.add('practice-new');
      box.replaceWith(freshCard);
      freshCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (error) {
      next.disabled = false;
      next.textContent = '再练一题（继续练习这个选词点）';
      answer.hidden = false;
      answer.replaceChildren(element('p', '', error.message || '新题生成失败，请稍后再试。'));
    }
  });
  box.append(next);
  return box;
}

function renderAnalysis(data, input, chosen, confidence, reasons) {
  result.replaceChildren();
  const top = element('div', 'analysis-topline'); top.append(element('p', 'result-kicker', 'LEXICHOICE ANALYSIS'), element('span', 'tag', input.domain)); result.append(top);
  const target = element('p', 'target-line'); target.append(document.createTextNode('本次目标表达  '), element('strong', '', input.target)); result.append(target);
  const student = element('section', 'student-choice');
  student.append(element('p', 'choice-label', '你的先行判断'));
  const chosenLine = element('p', 'student-choice-copy');
  appendHighlighted(chosenLine, `你选择了 “${chosen}”，信心程度：${confidence}${reasons.length ? `；主要依据：${reasons.join('、')}` : ''}。`, [chosen]);
  student.append(chosenLine);
  if (data.learner_feedback?.label || data.learner_feedback?.explanation) {
    const feedbackLine = element('p', 'feedback-line');
    appendHighlighted(feedbackLine, `${data.learner_feedback.label || ''}${data.learner_feedback.explanation ? `：${data.learner_feedback.explanation}` : ''}`, [chosen, data.recommendation?.expression]);
    student.append(feedbackLine);
  }
  result.append(student);

  const meaning = element('section', 'result-section'); meaning.append(element('h3', '', '这句里的词是什么意思？'));
  const meaningText = element('p', 'analysis-copy');
  appendHighlighted(meaningText, `${data.target_meaning || 'AI 暂未能确定目标表达的具体含义。'}${data.part_of_speech ? `（句中用法：${data.part_of_speech}）` : ''}`, [input.target]);
  meaning.append(meaningText); result.append(meaning);

  const focus = element('section', 'result-section'); focus.append(element('h3', '', '这些英文词各有啥侧重？'));
  const options = [{ expression: data.recommendation?.expression, focus: '当前语境下的推荐', when_to_use: data.recommendation?.reason, context_fit: '' }, ...(data.alternatives || [])];
  const seen = new Set();
  options.forEach((item) => {
    const expression = String(item.expression || '').trim(); if (!expression || seen.has(expression.toLowerCase())) return; seen.add(expression.toLowerCase());
    const row = element('div', 'alternative'); row.append(element('strong', '', expression));
    const detail = element('p', 'analysis-copy');
    appendHighlighted(detail, [item.focus, item.context_fit, item.when_to_use].filter(Boolean).join(' '), [expression, chosen, data.recommendation?.expression]);
    row.append(detail); focus.append(row);
  });
  result.append(focus);

  const usage = element('section', 'result-section'); usage.append(element('h3', '', '放在这里，用法合不合适？'));
  if (data.usage_notes?.length) {
    const list = element('ul', 'note-list');
    data.usage_notes.forEach((note) => { const item = element('li', 'analysis-copy'); appendHighlighted(item, note, [chosen, data.recommendation?.expression, ...currentCandidates]); list.append(item); });
    usage.append(list);
  }
  else usage.append(element('p', '', '本题没有额外用法提示。'));
  result.append(usage);

  const rule = element('section', 'result-section'); rule.append(element('h3', '', '下次遇到，怎么判断？'));
  const ruleText = element('p', 'rule-box analysis-copy');
  appendHighlighted(ruleText, data.transferable_rule || '先判断句子要表达的重点，再比较候选词在含义、搭配和语气上的差别。', [chosen, data.recommendation?.expression]);
  rule.append(ruleText); result.append(rule);
  if (data.caveat) result.append(element('p', 'caveat', data.caveat));
  result.append(element('p', 'caveat', 'AI 给出的是当前语境下的建议，不代表其他译法在所有语境里都错误。'));
  result.append(createPractice(data, input));
  const paths = element('div', 'next-paths');
  const newTranslation = element('button', 'new-exercise', '开始新的选词练习');
  newTranslation.type = 'button'; newTranslation.addEventListener('click', resetForNext);
  paths.append(newTranslation);
  result.append(paths);
}

function resetForNext() {
  sentenceField.value = ''; targetField.value = ''; domainField.value = ''; contextField.value = '';
  $('#context-file-status').textContent = '';
  document.querySelectorAll('input[name="confidence"],input[name="reason"]').forEach((input) => { input.checked = false; });
  choicePanel.hidden = true; currentCandidates = []; setFlow(1); setResultView('empty'); sentenceField.focus(); window.scrollTo({ top: 0, behavior: 'smooth' });
}

$('#new-profile-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const nickname = $('#nickname').value.trim();
  if (!nickname) return showProfileError('请输入一个昵称。');
  const existing = profileStore.profiles.find((profile) => profile.nickname.toLocaleLowerCase() === nickname.toLocaleLowerCase());
  if (existing) return showProfileError('这个昵称已经有学习档案，可以直接点上方档案进入。');
  const profile = { id: newId(), nickname, createdAt: Date.now(), records: [], tutorialSeen: false };
  profileStore.profiles.push(profile); persistProfiles(); $('#nickname').value = ''; showProfileError(); renderProfileGate(); enterProfile(profile.id);
});

$('#random-nickname').addEventListener('click', () => {
  const starts = ['糯米团', '星星糖', '小海獭', '云朵猫', '薄荷兔', '橘子汽水', '月亮邮差', '跳跳豆', '奶油吐司', '银河水母', '迷糊企鹅', '蓝莓松鼠'];
  const endings = ['同学', '选词家', '探险员', '翻译官', '小队长', '学习家', '观察员', '练习生'];
  let nickname = '';
  for (let attempt = 0; attempt < 20; attempt += 1) {
    nickname = `${starts[Math.floor(Math.random() * starts.length)]}${endings[Math.floor(Math.random() * endings.length)]}`;
    if (!profileStore.profiles.some((profile) => profile.nickname.toLocaleLowerCase() === nickname.toLocaleLowerCase())) break;
  }
  $('#nickname').value = nickname;
  showProfileError();
  $('#nickname').focus();
});

$('#switch-profile').addEventListener('click', () => {
  $('#app-shell').hidden = true; $('#profile-gate').hidden = false; $('#switch-profile').hidden = true;
  activeProfile = null; currentCandidates = []; renderProfileGate(); window.scrollTo({ top: 0, behavior: 'smooth' });
});

function startWelcomeTour() {
  $('#welcome-dialog').classList.add('tour-active');
  welcomeStage = 0;
  tutorialQuizChoice = '';
  tutorialQuizAnswered = false;
  tutorialReviewChoice = '';
  sentenceField.value = '这项政策有助于提高公众的环保意识。';
  targetField.value = '提高';
  domainField.value = 'General';
  contextField.value = '';
  $('#input-panel').classList.add('guide-focus');
  renderWelcomeStep();
}

function finishWelcome() {
  const dialog = $('#welcome-dialog');
  if (dialog.open) dialog.close();
  if (activeProfile) {
    activeProfile.tutorialSeen = true;
    persistProfiles();
  }
  document.querySelectorAll('.guide-focus').forEach((item) => item.classList.remove('guide-focus'));
  $('#welcome-dialog').classList.remove('tour-active');
  sentenceField.value = ''; targetField.value = ''; domainField.value = ''; contextField.value = '';
  document.querySelectorAll('input[name="confidence"],input[name="reason"]').forEach((input) => { input.checked = false; });
  choicePanel.hidden = true;
  currentCandidates = [];
  setFlow(1);
  renderReviewList();
  setResultView('empty');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  sentenceField.focus({ preventScroll: true });
}

function renderWelcomeStep() {
  const content = $('#welcome-content');
  content.replaceChildren();
  const progress = element('div', 'tour-progress');
  progress.append(element('span', 'welcome-sparkle', '✦'), element('span', '', `新手导览 · ${welcomeStage + 1} / 5`));
  content.append(progress);

  const makeHeader = (title, copy) => {
    content.append(element('h2', 'tour-title', title), element('p', 'tour-copy', copy));
  };
  const makeActions = (label, callback, secondaryLabel = '') => {
    const actions = element('div', 'welcome-actions tour-actions');
    if (secondaryLabel) {
      const back = element('button', 'welcome-skip', secondaryLabel);
      back.type = 'button'; back.addEventListener('click', () => { welcomeStage = Math.max(0, welcomeStage - 1); renderWelcomeStep(); });
      actions.append(back);
    } else actions.append(element('span', 'tour-action-spacer', ''));
    const next = element('button', 'welcome-start', label);
    next.type = 'button'; next.addEventListener('click', callback); actions.append(next); content.append(actions);
  };
  const panelForStage = welcomeStage === 0 ? '#input-panel' : welcomeStage === 1 || welcomeStage === 4 ? '#result-panel' : welcomeStage === 2 ? '.choice-panel' : '.review-panel';
  document.querySelectorAll('.guide-focus').forEach((item) => item.classList.remove('guide-focus'));
  $(panelForStage)?.classList.add('guide-focus');

  if (welcomeStage === 0) {
    makeHeader('先带来一句语境', '示例已经替你填好。目标不是背一个“标准答案”，而是看清这个句子想表达什么。');
    const example = element('div', 'tour-example tour-input-example');
    example.append(element('span', 'tour-kicker', '① 输入语境 · General'), element('p', 'tour-sentence', '这项政策有助于提高公众的环保意识。'));
    const fields = element('div', 'tour-field-row');
    fields.append(element('div', 'tour-field', '不确定的词\n提高'), element('div', 'tour-field', '学习场景\nGeneral · 通用'));
    example.append(fields, element('p', 'tour-example-note', '真实使用时可以补充更长的前后文。此处是互动演示，不调用 AI，也不会保存练习记录。'));
    content.append(example);
    makeActions('下一步：看看分析', () => { welcomeStage = 1; renderWelcomeStep(); });
  } else if (welcomeStage === 1) {
    makeHeader('AI 不只给答案，还解释“为什么”', '它会比较不同表达在意思重点、常见搭配、语气和句中作用上的差别。');
    const analysis = element('div', 'tour-analysis-card');
    analysis.append(element('span', 'tour-kicker', '示例分析 · 目标表达：提高'));
    const recommended = element('div', 'tour-recommendation');
    recommended.append(element('small', '', '更贴合这句的表达'), element('strong', '', 'raise awareness'), element('p', '', 'raise awareness 更像“让公众注意到环保议题”；increase awareness 也自然，但更强调意识程度或覆盖面增加。'));
    analysis.append(recommended);
    const note = element('p', 'tour-analysis-copy');
    note.append(document.createTextNode('enhance 更正式，常强调质量或深度；boost 语气更强，像是推动或宣传。它们不是绝对错误，只是表达重心不同。'));
    analysis.append(note);
    analysis.append(element('p', 'tour-rule', '带走的判断方法：先问“这句话想让人开始注意，还是想让已有认知增加？”再挑词。'));
    content.append(analysis);
    makeActions('明白了，去做一题', () => { welcomeStage = 2; renderWelcomeStep(); }, '上一步');
  } else if (welcomeStage === 2) {
    makeHeader('来一题小测：把判断方法用起来', '海报想让更多市民开始关注流浪动物领养。哪一个表达最贴近“让大家注意到这个议题”？');
    const quiz = element('div', 'tour-quiz-card');
    const choices = ['raise awareness', 'increase awareness', 'improve awareness'];
    choices.forEach((choice) => {
      const button = element('button', `tour-choice${tutorialQuizChoice === choice ? ' selected' : ''}`, choice);
      button.type = 'button'; button.setAttribute('aria-pressed', String(tutorialQuizChoice === choice));
      button.addEventListener('click', () => { tutorialQuizChoice = choice; renderWelcomeStep(); });
      quiz.append(button);
    });
    if (tutorialQuizAnswered) {
      const feedback = element('p', `tour-quiz-feedback${tutorialQuizChoice === 'raise awareness' ? ' correct' : ''}`,
        tutorialQuizChoice === 'raise awareness'
          ? '选得很贴切！这里强调“让公众开始注意到议题”。increase awareness 也可能成立，但更像已有认知的程度或范围增加。'
          : '再想想这句要做什么：它想让市民开始注意到一个议题。raise awareness 更直接突出“引起关注”；其他词并非所有语境都错，只是这里重心不同。');
      quiz.append(feedback);
    }
    content.append(quiz);
    if (tutorialQuizAnswered) makeActions('确认，体验复习', () => { welcomeStage = 3; renderWelcomeStep(); }, '上一步');
    else {
      const actions = element('div', 'welcome-actions tour-actions');
      const back = element('button', 'welcome-skip', '上一步'); back.type = 'button'; back.addEventListener('click', () => { welcomeStage = 1; renderWelcomeStep(); });
      const check = element('button', 'welcome-start', '确认我的选择'); check.type = 'button'; check.disabled = !tutorialQuizChoice;
      check.addEventListener('click', () => { tutorialQuizAnswered = true; renderWelcomeStep(); });
      actions.append(back, check); content.append(actions);
    }
  } else if (welcomeStage === 3) {
    makeHeader('隔一会儿，换个语境再试一次', '这就是复习：不照抄上次的句子，而是在新句子里重新判断。黄色提示帮你回想方法，答案仍由你自己选。');
    const review = element('div', 'tour-review-card');
    review.append(element('span', 'tour-kicker', '复习小练习 · General'), element('p', 'tour-sentence', '博物馆推出新展，希望让年轻人关注本地历史。'));
    review.append(element('p', 'tour-review-hint', '想想：这里是希望年轻访客“开始注意到”本地历史，还是已有认识变得更深入？'));
    review.append(element('p', 'tour-cloze', 'The museum’s new exhibit aims to ______ of local history among young visitors.'));
    ['raise awareness', 'increase awareness', 'improve awareness'].forEach((choice) => {
      const button = element('button', `tour-choice${tutorialReviewChoice === choice ? ' selected' : ''}`, choice);
      button.type = 'button'; button.setAttribute('aria-pressed', String(tutorialReviewChoice === choice));
      button.addEventListener('click', () => { tutorialReviewChoice = choice; renderWelcomeStep(); });
      review.append(button);
    });
    content.append(review);
    const actions = element('div', 'welcome-actions tour-actions');
    const back = element('button', 'welcome-skip', '上一步'); back.type = 'button'; back.addEventListener('click', () => { welcomeStage = 2; renderWelcomeStep(); });
    const check = element('button', 'welcome-start', '提交复习选择'); check.type = 'button'; check.disabled = !tutorialReviewChoice;
    check.addEventListener('click', () => { welcomeStage = 4; renderWelcomeStep(); });
    actions.append(back, check); content.append(actions);
  } else {
    makeHeader('看一看这次判断背后的线索', '复习分析会把新语境、你的选择和上次学到的方法放在一起，帮你看见自己是怎么迁移的。');
    const feedback = element('div', 'tour-analysis-card');
    feedback.append(element('span', 'tour-kicker', '复习分析 · 新语境迁移'));
    const compare = element('div', 'tour-choice-summary');
    compare.append(element('span', '', '上次学到：raise awareness'), element('strong', '', `这次你选：${tutorialReviewChoice}`));
    const sentence = element('p', 'tour-sentence', '博物馆推出新展，希望让年轻人关注本地历史。');
    const english = element('p', 'tour-cloze filled', 'The museum’s new exhibit aims to raise awareness of local history among young visitors.');
    const fit = element('p', 'tour-analysis-copy');
    fit.append(document.createTextNode(tutorialReviewChoice === 'raise awareness'
      ? '你抓住了句子的目的：让年轻访客开始注意到本地历史。raise awareness 很贴合；increase awareness 也自然，但更强调已有认知的增加。'
      : `你选了 ${tutorialReviewChoice}。它在某些语境下也可能成立；不过这句更强调让年轻访客开始注意到本地历史，所以 raise awareness 更贴合。increase awareness 通常更突出已有认知程度或覆盖面的增加。`));
    feedback.append(compare, sentence, english, fit, element('p', 'tour-rule', '你可以在“复习计划”里随时找到这些词；到期时它们会回到“待复习”。'));
    content.append(feedback);
    const actions = element('div', 'welcome-actions tour-actions');
    const back = element('button', 'welcome-skip', '再看一遍练习'); back.type = 'button'; back.addEventListener('click', () => { welcomeStage = 3; renderWelcomeStep(); });
    const done = element('button', 'welcome-start', '开始我的第一次练习 ↗'); done.type = 'button'; done.addEventListener('click', finishWelcome);
    actions.append(back, done); content.append(actions);
  }
}

$('#skip-welcome').addEventListener('click', finishWelcome);
$('#start-welcome').addEventListener('click', startWelcomeTour);
$('#welcome-dialog').addEventListener('close', () => {
  if (!activeProfile) return;
  activeProfile.tutorialSeen = true;
  persistProfiles();
});
$('#welcome-dialog').addEventListener('cancel', (event) => event.preventDefault());

$('#generate-button').addEventListener('click', async () => {
  const input = getStudyInput();
  if (!input.sentence || !input.target || !input.domain) {
    const missing = !input.sentence ? sentenceField : !input.target ? targetField : domainField;
    setResultView('error', !input.domain ? '请选择一个领域；只想了解通用用法时请选择 General。' : '请先填写一句中文语境，并标记一个不确定的词或短语。');
    missing.focus(); return;
  }
  busy(generateButton, true, '正在准备候选…'); choicePanel.hidden = true; setFlow(1);
  loadingMessage = '正在生成候选表达，不会给它们排序或揭示推荐答案。'; setResultView('loading');
  try {
    const payload = await postJson('/api/candidates', input);
    currentCandidates = setRandomOrder(payload.candidates || []);
    renderCandidates(); choicePanel.hidden = false; setFlow(2); setResultView('empty'); choicePanel.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (error) { setResultView('error', error.message); }
  finally { busy(generateButton, false, '生成候选表达'); }
});

$('#add-candidate').addEventListener('click', () => {
  const value = customCandidate.value.trim(); if (!value) return;
  if (currentCandidates.some((item) => item.toLowerCase() === value.toLowerCase())) { customCandidate.value = ''; return; }
  if (currentCandidates.length >= 7) { setResultView('error', '最多比较 7 个表达，避免一次分析过载。'); return; }
  const selected = candidateList.querySelector('input[name="candidate"]:checked')?.value || '';
  currentCandidates.push(value); renderCandidates(selected); customCandidate.value = '';
});
customCandidate.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); $('#add-candidate').click(); } });

$('#back-button').addEventListener('click', () => { choicePanel.hidden = true; setFlow(1); sentenceField.focus(); });

$('#analyze-button').addEventListener('click', async () => {
  const input = getStudyInput();
  const chosen = candidateList.querySelector('input[name="candidate"]:checked')?.value;
  const confidence = document.querySelector('input[name="confidence"]:checked')?.value;
  const reasons = [...document.querySelectorAll('input[name="reason"]:checked')].map((item) => item.value);
  if (!chosen) { setResultView('error', '先选择一个你最想使用的英文表达。'); return; }
  if (!confidence) { setResultView('error', '请标记一下你对这个选择有多确定。'); return; }
  busy(analyzeButton, true, '正在组织反馈…'); loadingMessage = 'AI 正在对照你的选择，梳理语义、候选差异和用法线索。'; setFlow(3); setResultView('loading');
  try {
    const payload = await postJson('/api/analyze', { ...input, candidates: currentCandidates, chosen, confidence, reasons });
    renderAnalysis(payload.analysis, input, chosen, confidence, reasons); setResultView('result'); setFlow(4);
    saveForReview(input, chosen, confidence, reasons, currentCandidates, payload.analysis);
    resultPanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) { setResultView('error', error.message); setFlow(2); }
  finally { busy(analyzeButton, false, '提交我的选择'); }
});

[sentenceField, targetField, domainField, contextField].forEach((field) => field.addEventListener('input', () => {
  if (!choicePanel.hidden) { choicePanel.hidden = true; currentCandidates = []; setFlow(1); }
  setResultView('empty');
}));
domainField.addEventListener('change', () => domainField.dispatchEvent(new Event('input', { bubbles: true })));

document.querySelectorAll('[data-review-tab]').forEach((tab) => tab.addEventListener('click', () => {
  activeReviewTab = tab.dataset.reviewTab;
  document.querySelectorAll('[data-review-tab]').forEach((item) => {
    const active = item === tab;
    item.classList.toggle('active', active);
    item.setAttribute('aria-selected', String(active));
  });
  renderReviewList();
}));

$('#choose-context-file').addEventListener('click', () => $('#context-file').click());
$('#context-file').addEventListener('change', async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  await readContextFile(file);
  event.target.value = '';
});

async function readContextFile(file) {
  const status = $('#context-file-status');
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (!['txt', 'md'].includes(extension)) {
    status.textContent = '目前支持 .txt 和 .md 文件。Word/PDF 暂不支持，请复制文字粘贴到框内。';
    status.className = 'context-file-status error';
    return;
  }
  if (file.size > 1_000_000) {
    status.textContent = '文件较大，请选择小于 1 MB 的文本文件。';
    status.className = 'context-file-status error';
    return;
  }
  try {
    const text = await file.text();
    contextField.value = text.slice(0, 6000);
    status.textContent = `${file.name} 已读入上下文框，可继续编辑。`;
    status.className = 'context-file-status success';
    contextField.dispatchEvent(new Event('input', { bubbles: true }));
  } catch {
    status.textContent = '读取文件失败，请直接复制文字粘贴。';
    status.className = 'context-file-status error';
  }
}

const dropzone = $('#context-dropzone');
['dragenter', 'dragover'].forEach((name) => dropzone.addEventListener(name, (event) => {
  event.preventDefault(); dropzone.classList.add('dragging');
}));
['dragleave', 'drop'].forEach((name) => dropzone.addEventListener(name, (event) => {
  event.preventDefault(); dropzone.classList.remove('dragging');
}));
dropzone.addEventListener('drop', async (event) => {
  const file = event.dataTransfer?.files?.[0];
  if (file) await readContextFile(file);
});

renderProfileGate();
