// Engine protocol tests: node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createRoom, pendingTurns, submitTurn, hostAction, joinSeat, submitReport, hasConsensus,
  extractVote, suggestPanel, buildFinalReportPrompt, transcriptMarkdown, summarize
} from '../src/engine.js';

const LONG_REPORT = '## Final Conclusion\n' + 'The panel agrees on a staged plan. '.repeat(12) + '\n## Confidence\nMedium.';
const panel = [{ name: 'Strategist' }, { name: 'Skeptic' }, { name: 'Engineer' }];
const answerAll = (room, vote) => {
  for (const t of pendingTurns(room)) submitTurn(room, t.participant_id, `${t.name} view on round ${t.round}.${vote ? `\nCONSENSUS: ${vote}` : ''}`);
};

test('round 1 prompts are independent and carry the role', () => {
  const room = createRoom({ question: 'Should we build or buy?', participants: panel });
  const turns = pendingTurns(room);
  assert.equal(turns.length, 3);
  assert.match(turns[1].prompt, /rigorous skeptic/);
  assert.match(turns[0].prompt, /answer independently/);
  assert.doesNotMatch(turns[0].prompt, /CONSENSUS: YES/);
});

test('round 2 shows only OTHER seats and requires a vote', () => {
  const room = createRoom({ question: 'Q?', participants: panel });
  answerAll(room);
  assert.equal(room.rounds.length, 2);
  const skeptic = pendingTurns(room).find(t => t.participant_id === 'skeptic');
  assert.match(skeptic.prompt, /Strategist said:/);
  assert.match(skeptic.prompt, /Engineer said:/);
  assert.doesNotMatch(skeptic.prompt, /Skeptic said:/);
  assert.match(skeptic.prompt, /Your own Round 1 answer was/);
  assert.match(skeptic.prompt, /CONSENSUS: YES/);
});

test('unanimous YES ends the debate; one NO keeps it going', () => {
  const room = createRoom({ question: 'Q?', participants: panel, maxRounds: 5 });
  answerAll(room);
  const turns = pendingTurns(room);
  submitTurn(room, turns[0].participant_id, 'ok\nCONSENSUS: YES');
  submitTurn(room, turns[1].participant_id, 'not yet\nCONSENSUS: NO');
  submitTurn(room, turns[2].participant_id, 'ok\nCONSENSUS: YES');
  assert.equal(room.status, 'running');
  assert.equal(room.rounds.length, 3);
  answerAll(room, 'YES');
  assert.equal(room.status, 'awaiting_report');
  assert.match(room.endReason, /Consensus reached in round 3/);
});

test('missing vote counts as NO; bolded vote is understood', () => {
  assert.equal(extractVote('blah'), null);
  assert.equal(extractVote('**CONSENSUS: YES**'), 'YES');
  assert.equal(extractVote('CONSENSUS: NO ... later CONSENSUS: YES'), 'YES');
  const room = createRoom({ question: 'Q?', participants: panel.slice(0, 2) });
  answerAll(room);
  const [a, b] = pendingTurns(room);
  submitTurn(room, a.participant_id, 'agree\nCONSENSUS: YES');
  submitTurn(room, b.participant_id, 'agree but forgot to vote');
  assert.equal(room.status, 'running');
});

test('round cap ends without consensus', () => {
  const room = createRoom({ question: 'Q?', participants: panel, maxRounds: 2 });
  answerAll(room);
  answerAll(room, 'NO');
  assert.equal(room.status, 'awaiting_report');
  assert.match(room.endReason, /Round limit reached \(2\)/);
});

test('host guidance reaches the next round and holds consensus open one round', () => {
  const room = createRoom({ question: 'Q?', participants: panel, maxRounds: 6 });
  answerAll(room);
  hostAction(room, { mode: 'facilitate', message: 'Consider the budget cap of $50k.' });
  answerAll(room, 'YES'); // unanimous, but the host just spoke
  assert.equal(room.status, 'running');
  assert.ok(pendingTurns(room)[0].prompt.includes('budget cap of $50k'));
  answerAll(room, 'YES');
  assert.equal(room.status, 'awaiting_report');
});

test('wrap_up: an unanswered round becomes final; a started round makes the next one final', () => {
  const room = createRoom({ question: 'Q?', participants: panel, maxRounds: 8 });
  answerAll(room);
  hostAction(room, { mode: 'wrap_up' }); // round 2 not started yet -> it is the final round
  assert.match(pendingTurns(room)[0].prompt, /FINAL ROUND/);
  answerAll(room, 'NO');
  assert.equal(room.status, 'awaiting_report');
  assert.match(room.endReason, /wrap-up/);

  const room2 = createRoom({ question: 'Q?', participants: panel, maxRounds: 8 });
  answerAll(room2);
  submitTurn(room2, 'strategist', 'started\nCONSENSUS: NO');
  hostAction(room2, { mode: 'wrap_up' }); // round 2 already started -> round 3 is final
  answerAll(room2, 'NO');
  assert.equal(room2.status, 'running');
  assert.match(pendingTurns(room2)[0].prompt, /FINAL ROUND: .*Round 3/);
  answerAll(room2, 'NO');
  assert.equal(room2.status, 'awaiting_report');
});

test('stop mid-round goes to report; report needs real content', () => {
  const room = createRoom({ question: 'Q?', participants: panel });
  answerAll(room);
  submitTurn(room, 'strategist', 'partial\nCONSENSUS: NO');
  hostAction(room, { mode: 'stop' });
  assert.equal(room.status, 'awaiting_report');
  assert.throws(() => submitReport(room, 'too short'), /too short/);
  const md = submitReport(room, LONG_REPORT);
  assert.equal(room.status, 'concluded');
  assert.match(md, /# Final Consensus Report/);
  assert.match(md, /Agent Mode/);
  assert.match(md, /Generated with Consensus Room/);
});

test('report prompt names the moderator and includes every round', () => {
  const room = createRoom({ question: 'Q?', participants: panel, moderator: 'Engineer', maxRounds: 2 });
  answerAll(room);
  answerAll(room, 'NO');
  const p = buildFinalReportPrompt(room);
  assert.match(p, /You are Engineer, the moderator/);
  assert.match(p, /Round 1:/);
  assert.match(p, /Round 2:/);
  assert.match(p, /## Who Argued What/);
});

test('external seats: starter cannot answer them; joiner can; double join refused', () => {
  const room = createRoom({ question: 'Q?', participants: [{ name: 'Strategist' }, { name: 'Codex', runtime: 'external' }] });
  assert.deepEqual(pendingTurns(room, { runtime: 'agent' }).map(t => t.participant_id), ['strategist']);
  assert.equal(pendingTurns(room, { runtime: 'external' })[0].joined, false);
  joinSeat(room, { agentName: 'Codex CLI' });
  assert.throws(() => joinSeat(room, { participantId: 'codex', agentName: 'Someone else' }), /already taken/);
  submitTurn(room, 'strategist', 'mine');
  assert.equal(room.rounds.length, 1); // still waiting on Codex
  submitTurn(room, 'codex', 'codex view');
  assert.equal(room.rounds.length, 2);
  assert.equal(room.rounds[0].transcripts[1].by, 'Codex CLI');
});

test('skip_seat lets the round close without an absent agent', () => {
  const room = createRoom({ question: 'Q?', participants: [{ name: 'A' }, { name: 'B' }, { name: 'Ghost', runtime: 'external' }] });
  submitTurn(room, 'a', 'a1');
  submitTurn(room, 'b', 'b1');
  assert.equal(room.rounds.length, 1);
  hostAction(room, { mode: 'skip_seat', participantId: 'ghost' });
  assert.equal(room.rounds.length, 2);
  assert.equal(pendingTurns(room).length, 2);
});

test('guards: duplicates, unknown seats, empty answers, panel size', () => {
  const room = createRoom({ question: 'Q?', participants: panel });
  submitTurn(room, 'skeptic', 'x');
  assert.throws(() => submitTurn(room, 'skeptic', 'again'), /already answered/);
  assert.throws(() => submitTurn(room, 'nobody', 'x'), /unknown participant_id/);
  assert.throws(() => submitTurn(room, 'engineer', '   '), /empty answer/);
  assert.throws(() => createRoom({ question: 'Q?', participants: [{ name: 'Solo' }] }), /at least 2/);
  assert.throws(() => createRoom({ question: '' }), /question is required/);
  const dup = createRoom({ question: 'Q?', participants: [{ name: 'CFO' }, { name: 'CFO' }] });
  assert.notEqual(dup.participants[0].id, dup.participants[1].id);
});

test('suggestPanel is diverse, sized, and always has a skeptic', () => {
  const p = suggestPanel('Should our SaaS startup raise prices for enterprise customers?', 5);
  assert.equal(p.length, 5);
  assert.ok(p.some(s => s.name === 'Skeptic'));
  assert.ok(p.some(s => s.name === 'Synthesizer'));
  assert.equal(new Set(p.map(s => s.name)).size, 5);
  assert.equal(suggestPanel('x', 2).length, 2);
});

test('transcript + summary reflect the debate', () => {
  const room = createRoom({ question: 'Q?', participants: panel, maxRounds: 2 });
  answerAll(room);
  answerAll(room, 'YES');
  const md = transcriptMarkdown(room);
  assert.match(md, /## Round 2/);
  assert.match(md, /CONSENSUS: YES/);
  const s = summarize(room);
  assert.equal(s.status, 'awaiting_report');
  assert.ok(s.participants.every(p => p.last_vote === 'YES'));
  assert.equal(hasConsensus(room), true);
});
