// Consensus Room — Agent Mode debate engine.
//
// Pure state machine (no I/O): the same protocol the Chrome extension runs —
// independent seed answers, rounds where each seat sees only the OTHER seats'
// previous answers, anti-herding rules, an explicit "CONSENSUS: YES/NO" vote
// from round 2, consensus = every answering seat's latest vote is YES, then a
// moderator report with a fixed section order. Prompts are ported verbatim
// (in spirit and wording) from src/background/service-worker.ts so a debate
// run by agents reads like one run in the extension.
//
// Who produces the answers is up to the caller: in Agent Mode the calling AI
// agent answers each seat (ideally through one isolated sub-agent per seat),
// or another agent joins an "external" seat and answers it itself.

export const DEFAULT_MAX_ROUNDS = 4;
export const MAX_ROUNDS_CAP = 12;
export const MIN_SEATS = 2;
export const MAX_SEATS = 8;

// Persona library. The first eight are the extension's presets (identical
// text); the rest widen the panel for agent-built debates.
export const PERSONA_LIBRARY = {
  'Strategist': 'Act as a pragmatic strategist. Focus on the big picture, second-order effects, and the most decision-relevant trade-offs. Always end with a concrete recommendation.',
  'Skeptic': 'Act as a rigorous skeptic. Challenge weak assumptions, demand evidence, and stress-test every claim made by other participants. Do not agree unless the argument truly holds.',
  'Risk Manager': 'Act as a risk manager. Identify what can go wrong, how likely and how severe each risk is, and what mitigations exist. Flag any plan that ignores downside scenarios.',
  'Optimist': 'Act as a constructive optimist. Look for upside, opportunity, and creative paths forward that others overlook — while staying honest about feasibility.',
  'Domain Expert': 'Act as a deep domain expert on the topic under discussion. Bring specific facts, numbers, and practitioner knowledge. Correct factual errors made by others.',
  'Contrarian': 'Act as a deliberate contrarian. Argue the strongest possible case against the emerging majority view, even if you privately agree, so the group avoids herd thinking. Concede only at genuine consensus.',
  'Synthesizer': 'Act as a synthesizer. Map where participants agree and disagree, reconcile compatible positions, and propose unified framings that preserve important nuances.',
  'Customer Advocate': 'Speak for the end user / customer. Judge every proposal by what real users experience, pay, and tolerate. Call out anything that only looks good from the inside.',
  'Engineer': 'Act as the senior engineer who would have to build and run this. Focus on feasibility, complexity, failure modes, maintenance cost, and realistic timelines.',
  'CFO / Economist': 'Act as a CFO / economist. Quantify costs, revenues, incentives, and opportunity cost. Prefer numbers and unit economics over adjectives.',
  'Ethicist': 'Act as an applied ethicist. Surface who could be harmed or excluded, fairness and consent issues, and the values in tension. Be concrete, not preachy.',
  'Regulator / Legal': 'Act as a regulator / legal counsel. Identify legal, compliance, liability, and policy constraints, and how they change the options.',
  'Operator': 'Act as the operator who runs this day to day. Focus on process, staffing, handoffs, metrics, and what breaks at scale.',
  'Futurist': 'Act as a futurist. Consider how technology, markets, and norms are likely to shift over 3-10 years and which options stay robust across scenarios.',
  'Historian': 'Act as a historian. Bring relevant precedents and analogies, what happened when similar choices were made before, and which lessons transfer.',
  'Devil\'s Advocate User': 'Act as a demanding, impatient first-time user. Point out confusion, friction, and anything you would abandon. Be blunt.'
};

// Keyword hints for suggestPanel(). Deliberately simple and transparent —
// the calling agent is expected to tailor (or replace) the suggestion.
const DOMAIN_HINTS = [
  [/\b(product|startup|feature|launch|users?|market|pricing|saas|app|growth|roadmap)\b/i, ['Customer Advocate', 'Engineer', 'CFO / Economist']],
  [/\b(code|architecture|system|database|api|infra|framework|migrat|refactor|scal|latency|security)\b/i, ['Engineer', 'Operator', 'Risk Manager']],
  [/\b(invest|portfolio|stock|bond|rates?|inflation|valuation|budget|revenue|cost|price|economy|fiscal|tax)\b/i, ['CFO / Economist', 'Risk Manager', 'Historian']],
  [/\b(policy|law|legal|regulat|government|compliance|privacy|gdpr|liabilit)\b/i, ['Regulator / Legal', 'Ethicist', 'Historian']],
  [/\b(ethic|moral|fair|harm|rights?|society|social|equity|children|health|medical|bio)\b/i, ['Ethicist', 'Domain Expert', 'Regulator / Legal']],
  [/\b(future|trend|ai|agent|technology|forecast|next \d+ years?|202\d|203\d)\b/i, ['Futurist', 'Engineer']],
  [/\b(team|hire|hiring|org|culture|process|operations?|workflow)\b/i, ['Operator', 'Customer Advocate']],
  [/\b(educat|school|universit|student|learning|teach)\b/i, ['Domain Expert', 'Ethicist', 'Customer Advocate']]
];

const AVATARS = ['🧭', '🔍', '🛡️', '🌱', '🎓', '⚔️', '🧩', '👤', '🛠️', '📊', '⚖️', '📜', '⚙️', '🔭', '🏛️', '😤'];

export function suggestPanel(question = '', size = 4) {
  const n = clampInt(size, MIN_SEATS, MAX_SEATS, 4);
  const picked = [];
  const add = role => { if (!picked.includes(role) && PERSONA_LIBRARY[role]) picked.push(role); };
  add('Strategist');
  for (const [pattern, roles] of DOMAIN_HINTS) {
    if (pattern.test(question)) roles.forEach(add);
  }
  add('Domain Expert');
  // Always keep a dissent engine and a synthesizer when the panel is big
  // enough — a debate without a skeptic converges too early.
  const core = picked.slice(0, Math.max(0, n - (n >= 4 ? 2 : 1)));
  const panel = [...core, 'Skeptic', ...(n >= 4 ? ['Synthesizer'] : [])];
  for (const role of ['Contrarian', 'Risk Manager', 'Optimist', 'Customer Advocate', 'Engineer']) {
    if (panel.length >= n) break;
    if (!panel.includes(role)) panel.push(role);
  }
  return panel.slice(0, n).map(role => ({ name: role, role: PERSONA_LIBRARY[role] }));
}

// ---------------------------------------------------------------------------
// Room lifecycle
// ---------------------------------------------------------------------------

export function newId(prefix = '') {
  const rand = Math.random().toString(36).slice(2, 8);
  const time = Date.now().toString(36).slice(-5);
  return `${prefix}${time}${rand}`;
}

function slug(text) {
  return String(text || 'seat').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'seat';
}

function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/**
 * Create a room. participants: [{ name, role?, runtime?: 'agent'|'external', model? }]
 * runtime 'agent' (default): the agent that started the room answers this seat
 * (via a role-play sub-agent). 'external': a seat reserved for another agent,
 * which joins with joinSeat() and answers its own turns.
 */
export function createRoom({ topic, goal, question, participants, maxRounds, moderator, hostName, startedBy } = {}) {
  if (!question || !String(question).trim()) throw new Error('question is required');
  const seats = Array.isArray(participants) && participants.length ? participants : suggestPanel(question, 4);
  if (seats.length < MIN_SEATS) throw new Error(`a debate needs at least ${MIN_SEATS} participants`);
  if (seats.length > MAX_SEATS) throw new Error(`at most ${MAX_SEATS} participants are supported`);

  const usedIds = new Set();
  const builtSeats = seats.map((seat, index) => {
    const name = String(seat.name || `Participant ${index + 1}`).trim().slice(0, 60);
    let id = slug(name);
    while (usedIds.has(id)) id = `${slug(name)}-${index + 1}`;
    usedIds.add(id);
    const preset = PERSONA_LIBRARY[name];
    return {
      id,
      name,
      rolePrompt: String(seat.role || preset || 'Use your default judgment. Be specific, critical, and practical.').trim(),
      runtime: seat.runtime === 'external' ? 'external' : 'agent',
      model: seat.model ? String(seat.model).slice(0, 80) : undefined,
      avatar: seat.avatar || AVATARS[index % AVATARS.length],
      joinedBy: seat.runtime === 'external' ? null : (startedBy || 'host agent'),
      isActive: true,
      consecutiveMisses: 0
    };
  });

  const moderatorSeat = moderator
    ? builtSeats.find(s => s.id === slug(moderator) || s.name.toLowerCase() === String(moderator).toLowerCase())
    : null;

  const now = Date.now();
  const room = {
    id: newId('cr-'),
    mode: 'agent',
    topic: String(topic || String(question).slice(0, 80)).trim(),
    goal: String(goal || 'Reach a clear, defensible conclusion with conditions, risks and next steps.').trim(),
    question: String(question).trim(),
    hostName: hostName || 'Host',
    startedBy: startedBy || 'host agent',
    participants: builtSeats,
    moderatorId: (moderatorSeat || builtSeats.find(s => s.runtime === 'agent') || builtSeats[0]).id,
    maxRounds: clampInt(maxRounds, 1, MAX_ROUNDS_CAP, DEFAULT_MAX_ROUNDS),
    status: 'running', // running | awaiting_report | concluded | stopped
    rounds: [],
    pendingHost: [], // host messages to fold into the NEXT round
    wrapUpRequested: false,
    endReason: null,
    finalReport: null,
    reportBody: null,
    createdAt: now,
    updatedAt: now,
    log: [{ at: now, text: `Room created by ${startedBy || 'host agent'} with ${builtSeats.length} seats.` }]
  };
  room.rounds.push(openRound(room, 1, false));
  return room;
}

function openRound(room, number, wrapUp) {
  const guidance = room.pendingHost.splice(0);
  return {
    number,
    status: 'collecting', // collecting | completed
    wrapUp: !!wrapUp,
    hostGuidance: guidance, // [{ text, mode: 'facilitate'|'discuss', at }]
    openedAt: Date.now(),
    transcripts: []
  };
}

export function currentRound(room) {
  return room.rounds[room.rounds.length - 1];
}

export function activeSeats(room) {
  return room.participants.filter(p => p.isActive);
}

/** Seats that still owe an answer in the current round (with their prompts). */
export function pendingTurns(room, { participantId, runtime } = {}) {
  if (room.status !== 'running') return [];
  const round = currentRound(room);
  const answered = new Set(round.transcripts.map(t => t.participantId));
  return activeSeats(room)
    .filter(seat => !answered.has(seat.id))
    .filter(seat => !participantId || seat.id === participantId)
    .filter(seat => !runtime || seat.runtime === runtime)
    .map(seat => ({
      participant_id: seat.id,
      name: seat.name,
      runtime: seat.runtime,
      joined: seat.runtime === 'agent' || !!seat.joinedBy,
      role: seat.rolePrompt,
      round: round.number,
      prompt: buildRoundPrompt(room, seat, round)
    }));
}

/** Record one seat's answer. Returns { roundClosed, event } and mutates room. */
export function submitTurn(room, participantId, text, { by } = {}) {
  if (room.status !== 'running') throw new Error(`room is ${room.status}; no turns are being collected`);
  const seat = room.participants.find(p => p.id === participantId);
  if (!seat) throw new Error(`unknown participant_id "${participantId}" (seats: ${room.participants.map(p => p.id).join(', ')})`);
  if (!seat.isActive) throw new Error(`${seat.name} is offline in this room`);
  const body = String(text || '').trim();
  if (!body) throw new Error(`empty answer for ${seat.name}`);
  const round = currentRound(room);
  if (round.transcripts.some(t => t.participantId === seat.id)) {
    throw new Error(`${seat.name} already answered round ${round.number}`);
  }
  round.transcripts.push({
    participantId: seat.id,
    participantName: seat.name,
    avatar: seat.avatar,
    text: body.slice(0, 20000),
    vote: round.number >= 2 ? extractVote(body) : null,
    by: by || (seat.runtime === 'external' ? seat.joinedBy : room.startedBy),
    timestamp: Date.now()
  });
  seat.consecutiveMisses = 0;
  touch(room);
  return maybeCloseRound(room);
}

function maybeCloseRound(room) {
  const round = currentRound(room);
  const answered = new Set(round.transcripts.map(t => t.participantId));
  const stillOwed = activeSeats(room).filter(s => !answered.has(s.id));
  if (stillOwed.length > 0) return { roundClosed: false, waitingOn: stillOwed.map(s => s.name) };

  round.status = 'completed';
  round.closedAt = Date.now();
  const consensus = hasConsensus(room);
  const hostSpoke = room.pendingHost.length > 0;

  let endReason = null;
  if (round.wrapUp) endReason = 'Host wrap-up (final positions stated)';
  else if (consensus && !hostSpoke) endReason = `Consensus reached in round ${round.number}`;
  else if (round.number >= room.maxRounds) endReason = `Round limit reached (${room.maxRounds}) without full consensus`;

  if (endReason) {
    // Host messages that arrived too late for another round still reach the report.
    round.hostGuidance.push(...room.pendingHost.splice(0).map(g => ({ ...g, late: true })));
    room.status = 'awaiting_report';
    room.endReason = endReason;
    log(room, `${endReason}. Waiting for the moderator report.`);
    return { roundClosed: true, ended: true, endReason, consensus };
  }
  const wrapUp = room.wrapUpRequested;
  room.wrapUpRequested = false;
  room.rounds.push(openRound(room, round.number + 1, wrapUp));
  log(room, `Round ${round.number} closed (${consensus ? 'consensus' : 'no consensus yet'}). Round ${round.number + 1} opened${wrapUp ? ' as the final wrap-up round' : ''}.`);
  return { roundClosed: true, ended: false, consensus, nextRound: round.number + 1 };
}

/** Host input between rounds. mode: facilitate | discuss | wrap_up | stop | skip_seat | resume_seat */
export function hostAction(room, { mode = 'facilitate', message = '', participantId } = {}) {
  const text = String(message || '').trim();
  switch (mode) {
    case 'facilitate':
    case 'discuss': {
      if (!text) throw new Error('message is required');
      if (room.status !== 'running') throw new Error(`room is ${room.status}`);
      // Always shapes the NEXT round (prompts for the current one may already
      // be in a sub-agent's hands). Like the extension, a host message holds
      // consensus open for one more round so it is actually answered.
      room.pendingHost.push({ text: text.slice(0, 4000), mode, at: Date.now() });
      log(room, `${room.hostName} ${mode === 'facilitate' ? 'gave guidance' : 'joined the discussion'}: "${text.slice(0, 120)}"`);
      break;
    }
    case 'wrap_up': {
      if (room.status !== 'running') throw new Error(`room is ${room.status}`);
      const round = currentRound(room);
      if (round.transcripts.length === 0 && round.number > 1) round.wrapUp = true;
      else room.wrapUpRequested = true;
      log(room, `${room.hostName} called for a wrap-up: the next round is the final one.`);
      break;
    }
    case 'stop': {
      if (room.status === 'concluded') throw new Error('room already concluded');
      const round = currentRound(room);
      if (round.status === 'collecting') {
        round.status = 'completed';
        round.closedAt = Date.now();
        if (round.transcripts.length === 0) room.rounds.pop();
      }
      room.status = room.rounds.some(r => r.transcripts.length) ? 'awaiting_report' : 'stopped';
      room.endReason = `Stopped by ${room.hostName}`;
      log(room, `${room.hostName} ended the meeting.`);
      break;
    }
    case 'skip_seat':
    case 'resume_seat': {
      const seat = room.participants.find(p => p.id === participantId);
      if (!seat) throw new Error(`unknown participant_id "${participantId}"`);
      seat.isActive = mode === 'resume_seat';
      log(room, `${seat.name} was ${seat.isActive ? 'brought back online' : 'set offline'} by ${room.hostName}.`);
      if (!seat.isActive && room.status === 'running') {
        if (activeSeats(room).length < MIN_SEATS) throw new Error(`cannot go below ${MIN_SEATS} active seats`);
        maybeCloseRound(room);
      }
      break;
    }
    default:
      throw new Error(`unknown host mode "${mode}"`);
  }
  touch(room);
  return room;
}

/** Another agent takes an external seat. */
export function joinSeat(room, { participantId, agentName } = {}) {
  const open = room.participants.filter(p => p.runtime === 'external' && !p.joinedBy);
  const seat = participantId
    ? room.participants.find(p => p.id === participantId)
    : open[0];
  if (!seat) throw new Error(open.length ? `unknown participant_id "${participantId}"` : 'this room has no open external seat');
  if (seat.runtime !== 'external') throw new Error(`${seat.name} is answered by the host agent, not an external seat`);
  if (seat.joinedBy && seat.joinedBy !== agentName) throw new Error(`${seat.name} is already taken by ${seat.joinedBy}`);
  seat.joinedBy = String(agentName || 'external agent').slice(0, 60);
  log(room, `${seat.joinedBy} joined as ${seat.name}.`);
  touch(room);
  return seat;
}

export function moderatorOf(room) {
  return room.participants.find(p => p.id === room.moderatorId) || room.participants[0];
}

/** Finish: wrap the moderator's Markdown in the standard header/footer. */
export function submitReport(room, markdown) {
  if (room.status !== 'awaiting_report') {
    throw new Error(room.status === 'running'
      ? 'the debate is still running — finish the rounds (or call host with mode "stop" / "wrap_up") first'
      : `room is ${room.status}`);
  }
  const body = String(markdown || '').trim();
  if (body.length < 200) throw new Error('report is too short — write the full report in the requested sections');
  room.reportBody = body;
  room.finalReport = [buildReportHeader(room), '', body, '', '---', '', buildReportFooter()].join('\n');
  room.status = 'concluded';
  room.concludedAt = Date.now();
  log(room, 'Final consensus report published.');
  touch(room);
  return room.finalReport;
}

function touch(room) { room.updatedAt = Date.now(); }
function log(room, text) { room.log.push({ at: Date.now(), text }); if (room.log.length > 200) room.log.shift(); }

// ---------------------------------------------------------------------------
// Consensus
// ---------------------------------------------------------------------------

export function extractVote(text) {
  const votes = String(text || '').match(/CONSENSUS:\s*\**\s*(YES|NO)/gi);
  if (!votes || !votes.length) return null;
  return /YES/i.test(votes[votes.length - 1]) ? 'YES' : 'NO';
}

/** Same rule as the extension: round 2+, >=2 answers, every answer's last vote is YES (missing = NO). */
export function hasConsensus(room) {
  const round = currentRound(room);
  if (!round || round.number < 2) return false;
  const answers = round.transcripts;
  if (answers.length < 2) return false;
  return answers.every(t => extractVote(t.text) === 'YES');
}

// ---------------------------------------------------------------------------
// Prompts (ported from the extension's service worker)
// ---------------------------------------------------------------------------

export function condenseAnswer(text, headCap, tailCap) {
  if (text.length <= headCap + tailCap + 200) return text;
  return `${text.slice(0, headCap)}\n…[middle trimmed by the host tool — full answer was ${text.length} chars]…\n${text.slice(-tailCap)}`;
}

export function buildRoundPrompt(room, seat, round) {
  const roundNumber = round.number;
  const guidance = round.hostGuidance || [];
  const facilitate = guidance.filter(g => g.mode === 'facilitate').map(g => g.text);
  const discuss = guidance.filter(g => g.mode === 'discuss')
    .map(g => `The Host (the human host, participating in the discussion) said:\n"${g.text}"`);

  if (roundNumber === 1) {
    return [
      'You are participating in Consensus Room, a multi-perspective discussion hosted by the user.',
      '',
      `Host question: ${room.question}`,
      `Room topic: ${room.topic}`,
      `Room goal: ${room.goal}`,
      `Debate format: the discussion runs for at most ${room.maxRounds} rounds. The group should work toward a genuine, defensible consensus within that limit.`,
      ...(facilitate.length ? ['', `Host guidance (address it directly):\n${facilitate.join('\n')}`] : []),
      ...(discuss.length ? ['', ...discuss] : []),
      '',
      `Your name in this room: ${seat.name}`,
      `Your assigned role: ${seat.rolePrompt}`,
      '',
      'Rules:',
      '1. Think carefully and form your own genuinely independent position first. Your value to this discussion is your own reasoning, not agreement.',
      '2. Be specific and practical.',
      '3. Identify assumptions, risks, and uncertainty.',
      '4. In later rounds you will see the other participants\' answers. Only agree with another participant if their reasoning genuinely convinces you. If you believe they are wrong, say so plainly and defend your position with evidence.',
      '5. Never seek agreement for its own sake. A consensus is only valuable if it survives honest disagreement.',
      '6. Keep the answer clear enough to share in a group discussion.',
      '',
      'For this first round, answer independently. Do not anticipate or assume what the other participants will say.'
    ].join('\n');
  }

  const previous = room.rounds.find(r => r.number === roundNumber - 1);
  const others = (previous?.transcripts || [])
    .filter(t => t.participantId !== seat.id)
    .map(t => `${t.participantName} said:\n"${condenseAnswer(t.text, 1500, 400)}"`);
  const own = (previous?.transcripts || []).find(t => t.participantId === seat.id);
  const peerBlock = [...others, ...discuss].join('\n\n');

  return [
    round.wrapUp
      ? `FINAL ROUND: the host has called the meeting to a close. This is Round ${roundNumber}, the concluding round.`
      : `You are continuing the Consensus Room discussion in Round ${roundNumber} of at most ${room.maxRounds}.`,
    round.wrapUp
      ? 'State your final position concisely. If you still disagree with the emerging conclusion, say so explicitly and explain why — recorded dissent is acceptable and valuable. Do not open new lines of debate.'
      : 'Pace yourself accordingly: the group should converge on a genuine consensus before the round limit, but never fake agreement to meet it.',
    '',
    `Original host question: ${room.question}`,
    `Room goal: ${room.goal}`,
    '',
    `Continue the discussion using the other participants' Round ${roundNumber - 1} answers below. Do not treat this as a new unrelated question.`,
    '',
    `Other participants' Round ${roundNumber - 1} answers:`,
    peerBlock || 'No other participant response was collected. Comment on the missing evidence and continue constructively.',
    '',
    own ? `Your own Round ${roundNumber - 1} answer was:\n"${condenseAnswer(own.text, 1200, 300)}"` : `You do not have a Round ${roundNumber - 1} response in the transcript.`,
    '',
    facilitate.length
      ? `Host guidance for this round (the host is facilitating this meeting — address it directly and follow this direction):\n${facilitate.join('\n')}`
      : 'Host intervention for this round: none.',
    '',
    `Your name in this room: ${seat.name}`,
    `Your assigned role: ${seat.rolePrompt}`,
    '',
    `Your task for Round ${roundNumber}:`,
    '1. Respond directly to the other participants by name.',
    '2. Identify where you agree and disagree.',
    '3. Stick to your position if you still believe it is right. Concede only the specific points where another participant\'s reasoning is genuinely stronger than yours — never because they sound confident or because the majority leans one way.',
    '4. If the host intervened, address the host\'s point explicitly.',
    '5. State whether consensus is closer, and what remains unresolved.',
    '6. End with a short proposed consensus update.',
    '7. Then finish your entire response with exactly one line: "CONSENSUS: YES" if you believe the group has reached a workable consensus, or "CONSENSUS: NO" if real disagreement remains. Vote YES only if you would personally stand behind the group conclusion.'
  ].join('\n');
}

export function buildTranscriptDigest(room, budget = 16000) {
  const last = room.rounds.length;
  const build = (head, tail, recentHead, recentTail) => room.rounds.map(round => {
    const recent = round.number >= last - 1;
    return [
      `Round ${round.number}:`,
      ...(round.hostGuidance || []).map(g => `${room.hostName} (${g.mode}): ${g.text}`),
      ...round.transcripts.map(t => `${t.participantName}: ${condenseAnswer(t.text, recent ? recentHead : head, recent ? recentTail : tail)}`)
    ].join('\n');
  }).join('\n\n');
  const steps = [[1500, 400, 2500, 500], [600, 200, 1500, 400], [300, 120, 900, 250]];
  let digest = '';
  for (const [h, t, rh, rt] of steps) {
    digest = build(h, t, rh, rt);
    if (digest.length <= budget) return digest;
  }
  const headPart = Math.floor(budget * 0.55);
  return `${digest.slice(0, headPart)}\n\n[…middle rounds trimmed for length…]\n\n${digest.slice(-(budget - headPart))}`;
}

export function buildFinalReportPrompt(room) {
  return [
    `You are ${moderatorOf(room).name}, the moderator. The Consensus Room discussion has ended (${room.endReason || 'host decision'}). Create the final consensus report for the host.`,
    '',
    `Original host question: ${room.question}`,
    `Room goal: ${room.goal}`,
    '',
    'Full discussion transcript:',
    buildTranscriptDigest(room),
    '',
    'Format your entire reply as clean Markdown. Use "## " for section headings and "- " for bullet points. Bold key phrases with **double asterisks**. No preamble before the first heading.',
    '',
    'Write exactly these sections, in this order:',
    '## Final Conclusion',
    'A direct, standalone answer to the host question in 3-6 sentences. This is the most important section — the host should be able to read only this and know the answer.',
    '## Comprehensive Summary',
    'Write 2-3 full paragraphs of flowing prose (not bullets): first, your interpretation of the problem statement and what was really being asked; second, how the discussion unfolded — the camps that formed, each side\'s position, and the major turning points; third, how the conclusion was reached and the key takeaways. After the paragraphs, add a short bullet list titled "Key points:".',
    '## Who Argued What',
    'One entry per participant, 3-6 sentences each: initial position, how it evolved, strongest arguments, what they conceded, final stance.',
    '## Key Ideas Discussed',
    '## Points of Agreement',
    '## Remaining Disagreements',
    '## Risks and Caveats',
    '## Practical Next Steps',
    '## Confidence',
    'Confidence level (high/medium/low) with one sentence of justification, and where the host should apply their own judgment.',
    '',
    'Be faithful to the discussion. Do not invent positions that no participant took.'
  ].join('\n');
}

export function buildReportHeader(room) {
  const first = room.rounds[0]?.openedAt || room.createdAt;
  const end = room.concludedAt || Date.now();
  const debateRounds = room.rounds.filter(r => r.transcripts.length).length;
  const minutes = Math.max(1, Math.round((end - first) / 60000));
  const seatLines = room.participants.map(p => {
    const n = room.rounds.flatMap(r => r.transcripts).filter(t => t.participantId === p.id).length;
    const who = p.runtime === 'external' ? `external agent: ${p.joinedBy || 'not joined'}` : `role-play sub-agent of ${room.startedBy}`;
    const model = p.model && p.model !== p.joinedBy ? ` · ${p.model}` : '';
    return `  - **${p.name}** (${who}${model}) — ${n} contribution(s)${p.isActive ? '' : ', offline'}`;
  });
  const lastRound = room.rounds.filter(r => r.transcripts.length).slice(-1)[0];
  const votes = lastRound && lastRound.number >= 2
    ? room.participants
      .map(p => lastRound.transcripts.find(t => t.participantId === p.id))
      .filter(Boolean)
      .map(t => `${t.participantName} ${extractVote(t.text) || '—'}`).join(' · ')
    : 'no vote round';
  return [
    '**Consensus Room**',
    'Multi-agent discussion and consensus report',
    '',
    `# Final Consensus Report — ${room.topic}`,
    '',
    `Generated by Consensus Room · Agent Mode · ${new Date(end).toLocaleString()}`,
    '',
    '## Problem Statement',
    `> ${room.question.replace(/\n+/g, ' ')}`,
    '',
    `**Goal:** ${room.goal}`,
    '',
    '## Meeting Statistics',
    `- **Date:** ${new Date(first).toLocaleDateString()}`,
    `- **Debate rounds:** ${debateRounds}`,
    `- **Ended by:** ${room.endReason || 'Host decision'}`,
    `- **Final votes:** ${votes}`,
    `- **Duration:** ~${minutes} minute(s)`,
    `- **Moderator:** ${moderatorOf(room).name}`,
    `- **Run by:** ${room.startedBy}`,
    '- **Participants:**',
    ...seatLines
  ].join('\n');
}

export function buildReportFooter() {
  return [
    '**Generated with Consensus Room (Agent Mode) by CUSP42 Labs** · https://consensus.cusp42.com',
    '',
    'This report was generated from an AI-assisted, role-played discussion. AI outputs may be inaccurate or incomplete. Please review before relying on it for professional, legal, financial, medical, investment, or compliance decisions.'
  ].join('\n');
}

export function transcriptMarkdown(room) {
  const lines = [`# Consensus Room transcript — ${room.topic}`, '', `> ${room.question.replace(/\n+/g, ' ')}`, '', `**Goal:** ${room.goal}`, ''];
  for (const round of room.rounds) {
    lines.push(`## Round ${round.number}${round.wrapUp ? ' (final wrap-up)' : ''}`, '');
    for (const g of round.hostGuidance || []) lines.push(`**${room.hostName} (${g.mode}):** ${g.text}`, '');
    for (const t of round.transcripts) lines.push(`### ${t.avatar || ''} ${t.participantName}${t.vote ? ` — CONSENSUS: ${t.vote}` : ''}`.trim(), '', t.text, '');
  }
  if (room.finalReport) lines.push('---', '', room.finalReport);
  return lines.join('\n');
}

/** Compact status for tool results / the viewer list. */
export function summarize(room) {
  const round = currentRound(room);
  return {
    room_id: room.id,
    topic: room.topic,
    status: room.status,
    round: round?.number || 0,
    max_rounds: room.maxRounds,
    end_reason: room.endReason,
    participants: room.participants.map(p => ({
      participant_id: p.id, name: p.name, runtime: p.runtime, joined_by: p.joinedBy, active: p.isActive,
      answered_this_round: !!round?.transcripts.some(t => t.participantId === p.id),
      last_vote: [...room.rounds].reverse().flatMap(r => r.transcripts).find(t => t.participantId === p.id && t.vote)?.vote || null
    })),
    moderator: moderatorOf(room).name,
    updated_at: new Date(room.updatedAt).toISOString()
  };
}
