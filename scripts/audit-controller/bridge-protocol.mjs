import { Buffer } from 'node:buffer';
import { isPlainObject, BridgeProtocolError } from './bridge-support.mjs';

export const TURN_OUTPUT_SOURCE = 'pi_turn_transcript';
export const REPORT_SCHEMA_VERSION = 1;
export const REPORT_BEGIN_MARKER = '<<<AGENT_BRIDGE_REPORT_BEGIN>>>';
export const REPORT_END_MARKER = '<<<AGENT_BRIDGE_REPORT_END>>>';
export const DEFAULT_PAGE_LIMIT = 16_384;
export const MAX_PAGE_LIMIT = 65_536;
export const DEFAULT_MAX_REPORT_BYTES = 4 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEVERITIES = new Set(['info', 'low', 'medium', 'high', 'critical']);
const REPORT_STATUSES = new Set(['completed', 'blocked', 'failed']);

export { BridgeProtocolError };

function hasLoneSurrogate(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function byteLengthUtf8(value) {
  return Buffer.byteLength(value, 'utf8');
}

function isCanonicalUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function validateReadyAck(ack, { role, root }) {
  if (!isPlainObject(ack) || ack.version !== 1) {
    throw new BridgeProtocolError('invalid_ready_ack', 'ready ack must be version 1 JSON object');
  }
  if (ack.role !== role) {
    throw new BridgeProtocolError('ready_ack_role_mismatch', `ready ack role ${ack.role} != ${role}`);
  }
  if (ack.root !== root) {
    throw new BridgeProtocolError('ready_ack_root_mismatch', 'ready ack root does not match replica root');
  }
  if (!isCanonicalUuid(ack.session)) {
    throw new BridgeProtocolError('invalid_ready_ack', 'ready ack session must be a canonical UUID');
  }
  return { version: 1, session: ack.session, role: ack.role, root: ack.root };
}

export function validateOutputPage(page, { sessionId, turn, offset, limit, totalBytes = null }) {
  if (!isPlainObject(page)) {
    throw new BridgeProtocolError('invalid_output_page', 'output page must be an object');
  }
  for (const field of [
    'session',
    'turn',
    'source',
    'offset',
    'next_offset',
    'total_bytes',
    'text',
    'eof',
  ]) {
    if (!Object.prototype.hasOwnProperty.call(page, field)) {
      throw new BridgeProtocolError('invalid_output_page', `output page is missing ${field}`);
    }
  }
  if (page.session !== sessionId) {
    throw new BridgeProtocolError(
      'output_session_mismatch',
      `output page session ${page.session} does not match ${sessionId}`
    );
  }
  if (!Number.isInteger(page.turn) || page.turn !== turn || turn < 1) {
    throw new BridgeProtocolError(
      'output_turn_mismatch',
      `output page turn ${page.turn} does not match requested numeric turn ${turn}`
    );
  }
  if (page.source !== TURN_OUTPUT_SOURCE) {
    throw new BridgeProtocolError(
      'invalid_output_source',
      `output page source ${page.source} != ${TURN_OUTPUT_SOURCE}`
    );
  }
  if (!Number.isInteger(page.offset) || page.offset !== offset) {
    throw new BridgeProtocolError(
      'output_offset_mismatch',
      `output page offset ${page.offset} does not match expected ${offset}`
    );
  }
  if (!Number.isInteger(page.total_bytes) || page.total_bytes < 0) {
    throw new BridgeProtocolError('invalid_output_page', 'output page total_bytes is invalid');
  }
  if (totalBytes !== null && page.total_bytes !== totalBytes) {
    throw new BridgeProtocolError(
      'output_total_mismatch',
      `output total_bytes changed from ${totalBytes} to ${page.total_bytes}`
    );
  }
  if (typeof page.text !== 'string' || hasLoneSurrogate(page.text)) {
    throw new BridgeProtocolError('invalid_output_utf8', 'output page text is not valid Unicode');
  }
  const bytes = byteLengthUtf8(page.text);
  if (!Number.isInteger(page.next_offset) || page.next_offset < page.offset) {
    throw new BridgeProtocolError('invalid_output_page', 'output page next_offset is invalid');
  }
  if (page.next_offset > page.total_bytes) {
    throw new BridgeProtocolError('output_offset_out_of_range', 'next_offset exceeds total_bytes');
  }
  if (page.next_offset - page.offset !== bytes) {
    throw new BridgeProtocolError(
      'output_length_mismatch',
      'next_offset - offset must equal returned UTF-8 byte length'
    );
  }
  if (bytes > limit) {
    throw new BridgeProtocolError('output_page_too_large', 'returned page exceeds requested limit');
  }
  if (bytes === 0) {
    throw new BridgeProtocolError('empty_output_page', 'empty output pages are not accepted');
  }
  if (typeof page.eof !== 'boolean') {
    throw new BridgeProtocolError('invalid_output_page', 'output page eof must be boolean');
  }
  if (page.eof !== (page.next_offset === page.total_bytes)) {
    throw new BridgeProtocolError(
      page.eof ? 'output_eof_mismatch' : 'truncated_output_page',
      'output page eof must match next_offset == total_bytes'
    );
  }
  return { ...page, bytes };
}

export async function collectTurnReport({
  sessionId,
  turn,
  requestPage,
  pageLimit = DEFAULT_PAGE_LIMIT,
  maxBytes = DEFAULT_MAX_REPORT_BYTES,
  initial = {},
  onPage = null,
}) {
  if (typeof sessionId !== 'string' || !sessionId) {
    throw new BridgeProtocolError('invalid_request', 'sessionId is required');
  }
  if (!Number.isInteger(turn) || turn < 1) {
    throw new BridgeProtocolError('invalid_turn', 'turn must be a positive integer');
  }
  if (typeof requestPage !== 'function') {
    throw new BridgeProtocolError('invalid_request', 'requestPage must be a function');
  }
  if (!Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > MAX_PAGE_LIMIT) {
    throw new BridgeProtocolError(
      'invalid_page_limit',
      `pageLimit must be between 1 and ${MAX_PAGE_LIMIT}`
    );
  }
  let offset = Number.isInteger(initial.offset) ? initial.offset : 0;
  let text = typeof initial.text === 'string' ? initial.text : '';
  let totalBytes = Number.isInteger(initial.totalBytes) ? initial.totalBytes : null;
  let pages = Number.isInteger(initial.pages) ? initial.pages : 0;
  if (offset < 0 || hasLoneSurrogate(text) || byteLengthUtf8(text) !== offset) {
    throw new BridgeProtocolError('invalid_collection_checkpoint', 'saved collection offset is inconsistent');
  }
  if (totalBytes !== null && (totalBytes < offset || totalBytes > maxBytes)) {
    throw new BridgeProtocolError('invalid_collection_checkpoint', 'saved collection total is invalid');
  }
  if (totalBytes !== null && offset === totalBytes) {
    if (offset === 0 || pages < 1 || pages > 100_000) {
      throw new BridgeProtocolError('invalid_collection_checkpoint', 'saved EOF checkpoint is invalid');
    }
    return { sessionId, turn, source: TURN_OUTPUT_SOURCE, text, totalBytes, pages };
  }
  let source = null;
  while (true) {
    if (pages >= 100_000) {
      throw new BridgeProtocolError('output_page_limit', 'output page count bound exceeded');
    }
    const page = await requestPage({ sessionId, turn, offset, limit: pageLimit });
    validateOutputPage(page, { sessionId, turn, offset, limit: pageLimit, totalBytes });
    if (source === null) {
      source = page.source;
    } else if (page.source !== source) {
      throw new BridgeProtocolError('invalid_output_source', 'output source changed between pages');
    }
    totalBytes = page.total_bytes;
    if (totalBytes > maxBytes) {
      throw new BridgeProtocolError('report_too_large', `report exceeds ${maxBytes} bytes`);
    }
    text += page.text;
    offset = page.next_offset;
    pages += 1;
    if (byteLengthUtf8(text) !== offset) {
      throw new BridgeProtocolError('output_length_mismatch', 'accumulated text does not match offset');
    }
    if (typeof onPage === 'function') {
      await onPage({ page, text, offset, totalBytes, pages, source });
    }
    if (page.eof) {
      if (offset !== totalBytes || byteLengthUtf8(text) !== totalBytes) {
        throw new BridgeProtocolError('truncated_output_page', 'output ended before total_bytes');
      }
      if (text.length === 0 || totalBytes === 0) {
        throw new BridgeProtocolError('empty_report', 'completed turn output is empty');
      }
      return { sessionId, turn, source, text, totalBytes, pages };
    }
  }
}

export function parseStructuredReport(text, { requestId, snapshotId, role }) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new BridgeProtocolError('empty_report', 'report text is empty');
  }
  const beginIndex = text.indexOf(REPORT_BEGIN_MARKER);
  if (beginIndex < 0) {
    throw new BridgeProtocolError('missing_begin_marker', 'report begin marker is missing');
  }
  if (text.indexOf(REPORT_BEGIN_MARKER, beginIndex + REPORT_BEGIN_MARKER.length) >= 0) {
    throw new BridgeProtocolError('duplicate_begin_marker', 'report begin marker appears more than once');
  }
  const endIndex = text.indexOf(REPORT_END_MARKER);
  if (endIndex < 0) {
    throw new BridgeProtocolError('missing_end_marker', 'report end marker is missing');
  }
  if (text.indexOf(REPORT_END_MARKER, endIndex + REPORT_END_MARKER.length) >= 0) {
    throw new BridgeProtocolError('duplicate_end_marker', 'report end marker appears more than once');
  }
  if (endIndex < beginIndex) {
    throw new BridgeProtocolError('end_before_begin', 'report end marker appears before begin marker');
  }
  if (text.slice(endIndex + REPORT_END_MARKER.length).trim() !== '') {
    throw new BridgeProtocolError('trailing_report_content', 'content appears after report end marker');
  }
  const body = text.slice(beginIndex + REPORT_BEGIN_MARKER.length, endIndex).trim();
  if (!body) {
    throw new BridgeProtocolError('empty_report', 'report body is empty');
  }
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    throw new BridgeProtocolError('invalid_report_json', `report JSON is invalid: ${error.message}`);
  }
  if (!isPlainObject(parsed)) {
    throw new BridgeProtocolError('invalid_report_schema', 'report JSON must be an object');
  }
  if (parsed.schemaVersion !== REPORT_SCHEMA_VERSION || parsed.kind !== 'bridge_report') {
    throw new BridgeProtocolError(
      'invalid_report_schema',
      'report requires schemaVersion 1 and kind bridge_report'
    );
  }
  if (parsed.requestId !== requestId) {
    throw new BridgeProtocolError(
      typeof parsed.requestId === 'string' && parsed.requestId
        ? 'stale_report_request'
        : 'invalid_report_schema',
      'report requestId does not match request'
    );
  }
  if (parsed.snapshotId !== snapshotId) {
    throw new BridgeProtocolError(
      typeof parsed.snapshotId === 'string' && parsed.snapshotId
        ? 'stale_report_snapshot'
        : 'invalid_report_schema',
      'report snapshotId does not match request'
    );
  }
  if (parsed.role !== role) {
    throw new BridgeProtocolError('report_role_mismatch', 'report role does not match request role');
  }
  if (!REPORT_STATUSES.has(parsed.status)) {
    throw new BridgeProtocolError('invalid_report_schema', 'report status is invalid');
  }
  if (typeof parsed.summary !== 'string' || !parsed.summary.trim()) {
    throw new BridgeProtocolError('invalid_report_schema', 'report summary is required');
  }
  if (
    !Array.isArray(parsed.findings) ||
    parsed.findings.some(
      (finding) =>
        !isPlainObject(finding) ||
        typeof finding.id !== 'string' ||
        !finding.id.trim() ||
        !SEVERITIES.has(finding.severity) ||
        typeof finding.summary !== 'string' ||
        !finding.summary.trim()
    )
  ) {
    throw new BridgeProtocolError(
      'invalid_report_schema',
      'report findings must be objects with id, severity, and summary'
    );
  }
  return parsed;
}
