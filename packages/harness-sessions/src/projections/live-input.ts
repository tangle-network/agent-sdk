/** Fleet stamps its status-file destination into the launch prompt, even when it
 * starts a lane in a project checkout. Keep this attribution across turns. */
export function launchSupervisor(text: string): string | null {
  const match = /^Keep [^\n]*\/status\/([\w.-]+)--([\w.-]+)\.md current with Goal, Done, In progress, Blocked and Next\b/mu.exec(text)
  if (match) return fleetSupervisor(match[1]!, match[2]!)
  // An older launch format directs the lane to read its operator's brief
  // and explicitly names that operator as the sender.
  const sender = /\bfrom (op-[\w.-]+):operator\b/iu.exec(text)?.[1]
  return sender && /^read\b/iu.test(text.trimStart()) && text.includes('/' + sender + '/') ? sender : null
}

export function fleetSupervisor(session: string, lane: string): string {
  return lane === 'operator' ? session + ':operator' : session
}

export function asksRecipient(text: string, supervised: boolean): boolean {
  const prose = text.replace(/^```[^\n]*\n[\s\S]*?^```[^\n]*/gmu, '')
    .replace(/^\s*>[^\n]*/gmu, '').replace(/`[^`\n]*`|https?:\/\/\S+/gu, '')
  const lines = prose.trim().split(/\n/u).filter(l => l.trim())
  return lines.some((line, index) => {
    // Examples quoted in a report and questions used as section headings
    // describe the work. Neither asks the recipient to respond.
    if (/^\s*(?:#|\|)/u.test(line)) return false
    const s = line.replace(/“[^”]*”|"[^"\n]*"/gu, '').trim().replace(/^[\s*-]+/u, '')
    // A pending decision addressed to this supervisor is actionable even
    // when the agent writes it as a request for authorization.
    const addressee = supervised ? /\b(?:you|the (?:lead|operator|supervisor))\s+to\s+(?:approve|authorize|choose|confirm|decide|sign off)\b/iu : /\byou to (?:approve|authorize|choose|confirm|decide|sign off)\b/iu
    if (/\b(?:waiting (?:on|for)|need)\b/iu.test(s) && addressee.test(s)) return true
    if (supervised && /\b(?:awaiting|waiting (?:on|for)|blocked (?:on|until))\b[^.!?]{0,90}\b(?:lead|operator|supervisor)(?:['’]s)? (?:decision|approval|confirmation|permission)\b/iu.test(s)) return true
    if (/^(?:(?:I(?: am|['’]m)|we(?: are|['’]re))\s+)?(?:still )?(?:awaiting|waiting (?:on|for)) (?:your|a|the) (?:decision|approval|authorization|permission) (?:on|to|whether|before)\b/iu.test(s)) return true
    return /\b(?:can|could|will|would|do|did|are|have) you\b[^?？]*[?？]|\b(?:may|shall|should|can) (?:I|we)\b[^?？]*[?？]/iu.test(s) ||
      /^(?:which|what|when|where|how|who)\b[^?？]*[?？][\s*]*$/iu.test(s) && (index === lines.length - 1 || /\b(?:you|your|prefer|should I|should we)\b/iu.test(s)) ||
      /^(?:please\s+)(?:choose|confirm|approve|decide|reply|select|tell me|let me know)\b|^(?:choose|confirm whether|let me know (?:which|whether)|tell me which)\b/iu.test(s) ||
      /\b(?:awaiting|waiting for|need) your (?:decision|answer|approval|confirmation|input)\b/iu.test(s)
  })
}

export const doorbell = /^\s*(?:\[[^\]\n]*queued[^\]\n]*\]\s*)?\[fleet-message-id:([^\]\n]+)\]\s+fleet inbox --read\b/u
export const inboxRead = /\bfleet\s+inbox\s+[^\n]*?--read\b/u

/** Only consume delivered bodies. A mailbox notification or an empty poll
 * cannot answer a question. Command runners may wrap stdout in a JSON result. */
export function deliveredBodies(output: unknown, ids: readonly string[], selected: boolean, depth = 0): { id: string; body: string }[] {
  if (depth > 8) return []
  const nested = (value: unknown) => deliveredBodies(value, ids, selected, depth + 1)
  if (typeof output === 'string') {
    const s = output.replace(/^[\s\S]*?\n(?:Final output|Output):\n/u, '').trim()
    if (s.startsWith('{') || s.startsWith('[')) {
      try { return nested(JSON.parse(s)) } catch { /* A formatted CLI result can include other lines. */ }
    }
    // Shell pipelines commonly select ID and body with jq's @tsv. Require
    // a matching doorbell or the explicit ID/body selection at the read call.
    return s.split('\n').flatMap(line => {
      const tab = line.indexOf('\t')
      const id = line.slice(0, tab)
      return tab > 0 && (ids.includes(id) || selected && /^[\w.-]+$/u.test(id)) ? [{ id, body: line.slice(tab + 1) }] : []
    })
  }
  if (!output || typeof output !== 'object') return []
  if (Array.isArray(output)) return output.flatMap(nested)
  const r = output as Record<string, unknown>
  if (Array.isArray(r.batch)) return r.batch.flatMap(nested)
  if (typeof r.id === 'string' && typeof r.body === 'string' && typeof r.receipt_command === 'string' &&
      r.receipt_command.startsWith('fleet inbox --ack ' + r.id + ' ')) return [{ id: r.id, body: r.body }]
  if (r.output) return nested(r.output)
  if (r.type === 'text' || r.type === 'input_text') return nested(r.text)
  return []
}
