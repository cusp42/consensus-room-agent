// The Consensus Room tools as plain functions — shared by the MCP server
// (server.js, which adds schemas + the live viewer) and the dependency-free
// command-line runner (scripts/room.mjs, for sandboxes without npm).
// Imports only Node built-ins and the engine/store/render modules.
import {
  createRoom, pendingTurns, submitTurn, hostAction, joinSeat, submitReport, summarize,
  buildFinalReportPrompt, moderatorOf, transcriptMarkdown, suggestPanel, PERSONA_LIBRARY
} from './engine.js';
import { saveRoom, loadRoom, withRoom, listRooms, writeReportFiles, HOME } from './store.js';
import { reportDocument } from './render.js';

export const TOOL_NAMES = [
  'consensus_suggest_panel', 'consensus_start', 'consensus_submit_turns', 'consensus_get_turns',
  'consensus_join', 'consensus_host', 'consensus_submit_report', 'consensus_get_room', 'consensus_list_rooms'
];

function need(value, name) {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) throw new Error(`${name} is required`);
  return value;
}

export function viewerUrl(viewer, roomId) {
  return viewer ? `${viewer.url}/room/${roomId}` : null;
}

/** What the calling agent should do next, with everything it needs inline. */
export function nextAction(room, viewer, { participantId } = {}) {
  const base = { room_id: room.id, status: room.status, viewer_url: viewerUrl(viewer, room.id) };
  if (room.status === 'running') {
    const forCaller = participantId
      ? pendingTurns(room, { participantId })
      : pendingTurns(room, { runtime: 'agent' });
    const external = participantId ? [] : pendingTurns(room, { runtime: 'external' });
    if (forCaller.length) {
      return {
        ...base,
        round: forCaller[0].round,
        next_action: participantId
          ? `Answer your seat's prompt below in character, then call consensus_submit_turns with participant_id "${participantId}".`
          : `Answer these ${forCaller.length} turn(s), then call consensus_submit_turns with all of them. For genuinely independent perspectives, give each prompt to its own fresh sub-agent with NO other context (not this conversation, not the other seats' drafts) and submit each sub-agent's reply verbatim. If you cannot spawn sub-agents, answer each seat yourself, strictly in its role, without reusing another seat's reasoning.`,
        turns: forCaller.map(t => ({ participant_id: t.participant_id, name: t.name, prompt: t.prompt })),
        ...(external.length ? { also_waiting_on_external_agents: external.map(t => `${t.name}${t.joined ? '' : ' (seat not joined yet)'}`) } : {})
      };
    }
    if (external.length) {
      return {
        ...base,
        next_action: `Waiting on external agent seat(s): ${external.map(t => t.name).join(', ')}. Call consensus_get_turns again in ~30-60 seconds. If an agent never shows up, call consensus_host with mode "skip_seat" for that participant_id.`,
        waiting_on: external.map(t => ({ participant_id: t.participant_id, name: t.name, joined: t.joined }))
      };
    }
    return { ...base, next_action: 'Nothing is owed by you right now. Call consensus_get_turns to check again.' };
  }
  if (room.status === 'awaiting_report') {
    const mod = moderatorOf(room);
    return {
      ...base,
      end_reason: room.endReason,
      next_action: `The debate has ended (${room.endReason}). Write the final report as the moderator (${mod.name}) — ideally in a fresh sub-agent given only report_prompt — then call consensus_submit_report with the Markdown.`,
      moderator: mod.name,
      report_prompt: buildFinalReportPrompt(room)
    };
  }
  if (room.status === 'concluded') {
    return {
      ...base,
      next_action: 'Done. Show the user the Final Conclusion and the viewer / report links.',
      report_files: room.reportFiles || null
    };
  }
  return { ...base, next_action: 'The meeting was stopped before any answers were collected.' };
}

/**
 * Build the tool functions. getViewer(): Promise<{url}|null> supplies the live
 * viewer (the MCP server starts one; the CLI runner passes none).
 * openBrowser(url) is called by consensus_start when open_viewer is not false.
 */
export function createTools({ getViewer = async () => null, openBrowser = () => {} } = {}) {
  return {
    async consensus_suggest_panel({ question, size } = {}) {
      need(question, 'question');
      return {
        suggested_panel: suggestPanel(question, size || 4),
        persona_library: PERSONA_LIBRARY,
        tips: [
          'Include at least one seat that is likely to disagree (Skeptic / Contrarian) and one that synthesizes.',
          'Prefer concrete stakeholders for the domain (e.g. "Hospital CFO", "Patient advocate") over generic labels.',
          '3-5 seats and 3-4 rounds is the sweet spot; more seats = longer prompts and slower rounds.'
        ]
      };
    },

    async consensus_start({ question, topic, goal, participants, max_rounds, moderator, agent_name, host_name, open_viewer } = {}) {
      need(question, 'question');
      const room = createRoom({ question, topic, goal, participants, maxRounds: max_rounds, moderator, startedBy: agent_name || 'AI agent', hostName: host_name });
      saveRoom(room);
      const viewer = await getViewer();
      if (open_viewer !== false && viewer) openBrowser(viewerUrl(viewer, room.id));
      const externals = room.participants.filter(p => p.runtime === 'external');
      return {
        ...nextAction(room, viewer),
        panel: room.participants.map(p => ({ participant_id: p.id, name: p.name, runtime: p.runtime, role: p.rolePrompt })),
        max_rounds: room.maxRounds,
        moderator: moderatorOf(room).name,
        ...(externals.length ? { invite_other_agents: `Ask the other agent(s) to call consensus_join with room_id "${room.id}"${externals.length > 1 ? ' and their participant_id' : ''} (open seats: ${externals.map(p => p.id).join(', ')}).` } : {}),
        tell_the_user: viewer
          ? `Live view: ${viewerUrl(viewer, room.id)} — they can watch, steer as host, and share the report there.`
          : 'No live viewer in this run; the transcript and report are returned in the results and saved as files.'
      };
    },

    async consensus_submit_turns({ room_id, turns, agent_name } = {}) {
      need(room_id, 'room_id');
      if (!Array.isArray(turns) || !turns.length) throw new Error('turns must be a non-empty array of {participant_id, text}');
      const accepted = [];
      const warnings = [];
      const { room } = withRoom(room_id, r => {
        for (const turn of turns) {
          const roundNo = r.rounds[r.rounds.length - 1].number;
          submitTurn(r, turn.participant_id, turn.text, { by: agent_name });
          accepted.push(turn.participant_id);
          if (roundNo >= 2 && !/CONSENSUS:\s*\**\s*(YES|NO)/i.test(turn.text)) warnings.push(`${turn.participant_id}: no "CONSENSUS: YES/NO" line — counted as NO.`);
          if (r.status !== 'running') break;
        }
      });
      const viewer = await getViewer();
      const callerSeat = room.participants.find(p => accepted.includes(p.id) && p.runtime === 'external');
      return { accepted, ...(warnings.length ? { warnings } : {}), ...nextAction(room, viewer, callerSeat ? { participantId: callerSeat.id } : {}) };
    },

    async consensus_get_turns({ room_id, participant_id } = {}) {
      const room = loadRoom(need(room_id, 'room_id'));
      return { ...nextAction(room, await getViewer(), { participantId: participant_id }), summary: summarize(room) };
    },

    async consensus_join({ room_id, agent_name, participant_id } = {}) {
      need(room_id, 'room_id'); need(agent_name, 'agent_name');
      let seat;
      const { room } = withRoom(room_id, r => { seat = joinSeat(r, { participantId: participant_id, agentName: agent_name }); });
      return { joined_as: { participant_id: seat.id, name: seat.name, role: seat.rolePrompt }, ...nextAction(room, await getViewer(), { participantId: seat.id }) };
    },

    async consensus_host({ room_id, mode, message, participant_id } = {}) {
      need(room_id, 'room_id'); need(mode, 'mode');
      const { room } = withRoom(room_id, r => hostAction(r, { mode, message, participantId: participant_id }));
      return nextAction(room, await getViewer());
    },

    async consensus_submit_report({ room_id, report_markdown } = {}) {
      need(room_id, 'room_id'); need(report_markdown, 'report_markdown');
      const { room } = withRoom(room_id, r => {
        submitReport(r, report_markdown);
        r.reportFiles = writeReportFiles(r, { markdown: r.finalReport, html: reportDocument(r), transcript: transcriptMarkdown(r) });
      });
      const viewer = await getViewer();
      return {
        ...nextAction(room, viewer),
        report_page: viewer ? `${viewer.url}/room/${room.id}/report.html` : null,
        final_report_markdown: room.finalReport
      };
    },

    async consensus_get_room({ room_id, format } = {}) {
      const room = loadRoom(need(room_id, 'room_id'));
      const viewer = await getViewer();
      if (format === 'transcript') return { room_id, viewer_url: viewerUrl(viewer, room_id), transcript_markdown: transcriptMarkdown(room) };
      if (format === 'report') return { room_id, viewer_url: viewerUrl(viewer, room_id), final_report_markdown: room.finalReport || null, status: room.status };
      return { ...summarize(room), viewer_url: viewerUrl(viewer, room_id), question: room.question, goal: room.goal };
    },

    async consensus_list_rooms({ limit } = {}) {
      const viewer = await getViewer();
      return {
        viewer: viewer?.url || null,
        data_dir: HOME,
        rooms: listRooms().slice(0, limit || 10).map(r => ({ ...summarize(r), viewer_url: viewerUrl(viewer, r.id) }))
      };
    }
  };
}
