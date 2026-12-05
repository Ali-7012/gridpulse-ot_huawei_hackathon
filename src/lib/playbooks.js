// GridPulse OT — remediation playbooks (read-only decision support: GridPulse never sends commands).
// Network playbooks use Huawei VRP CLI to be run by an operator on the gateway/router.
// <gateway> and <rtu> are placeholders the operator replaces with the site's real addresses.

const NETWORK = {
  layer: 'network',
  steps: [
    'Confirm the alarm is network-side: transformer temperature, bus voltage and load are within normal bands.',
    'Log in to the SS-01 gateway and check physical/link state and error counters on the WAN uplink.',
    'Verify routing: look for missing routes, flapping neighbours or a changed next hop toward the control centre.',
    'Measure end-to-end loss and latency from the control centre to the gateway.',
    'Trace the path to an unreachable RTU to find the failing hop.',
    'Review the log buffer for interface flaps, BGP/OSPF neighbour resets or route withdrawals around the alarm time.',
    'If the primary WAN link is the cause, fail over to the backup link per site procedure and keep monitoring.',
  ],
  cli: [
    'display interface brief',
    'display ip routing-table',
    'display ospf peer brief',
    'display bgp peer',
    'ping -c 100 <gateway>',
    'tracert <rtu>',
    'display logbuffer',
  ],
}

const PHYSICAL = {
  layer: 'physical',
  steps: [
    'Confirm the alarm is equipment-side: WAN latency, packet loss and RTU count are normal, so the readings are trustworthy.',
    'Check transformer load against the 30 MW rating; request load reduction if it is near or above rating.',
    'Dispatch the field crew to inspect cooling fans/radiators and the oil level and oil temperature gauges.',
    'Review protection relay event logs for overload, over-temperature or voltage events.',
    'Coordinate a load transfer to a parallel transformer or adjacent feeder with the control-room dispatcher.',
    'If temperature keeps rising past 95 °C, follow the site procedure to de-energise under authorised switching orders.',
  ],
  cli: [],
}

const COMPOUND = {
  layer: 'compound',
  steps: [
    'Restore visibility first: telemetry is degraded, so equipment readings may be stale or incomplete.',
    'Run the network checks below to recover the SCADA path to SS-01.',
    'Once telemetry is trustworthy, verify the asset on site: dispatch the field crew to check the transformer cooling, oil level and relay event logs.',
    'Compare the field readings with the recovered telemetry, and check load against the 30 MW rating.',
    'Coordinate a load transfer with the dispatcher if the physical fault is confirmed.',
  ],
  cli: NETWORK.cli,
}

const NONE = {
  layer: 'none',
  steps: ['No action required. All monitored metrics are within normal bands; continue routine monitoring.'],
  cli: [],
}

const BY_CLASS = { network: NETWORK, physical: PHYSICAL, compound: COMPOUND, normal: NONE }

/** Playbook for a fault class, in the contract shape { layer, steps, cli }. */
export function getPlaybook(faultClass) {
  const p = BY_CLASS[faultClass] || NONE
  return { layer: p.layer, steps: [...p.steps], cli: [...p.cli] }
}
