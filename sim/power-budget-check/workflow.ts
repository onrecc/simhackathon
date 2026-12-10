// @sim-sdk 1
import { agent, codeFile, fn, response, t, table, trigger, workflow } from '@sim/workflow-sdk'

export default workflow(
  'Power Budget Check',
  {
    description:
      'Regulator thermal check plus a sleep-aware current estimate. Complements HW Design Pipeline v2 Code Checks (which already gate battery life, rail budget and regulator current): the only pass/fail gate here is thermal, Tj = Ta + Pd x thetaJA <= Tjmax - 20 C at worst-case input, including regulators outside the cached facts list. Also reports per-part duty-cycle runtime as information. Child-callable after Build BOM.',
  },
  () => {
    const start = trigger.start('Start', {
      inputFormat: {
        spec_text: 'string',
        requirements: 'string',
        bom_lines: 'string',
        regulator_mpn: 'string',
        battery_mah: 'number',
        runtime_target_h: 'number',
        run_id: 'string',
        ambient_c: 'number',
      },
    })
    const prepare = fn('Prepare', { code: codeFile('./functions/prepare.js') })
    start.to(prepare)
    const profile = agent(
      'Current Profile',
      {
        messages: [
          {
            role: 'system',
            content:
              'You are a hardware power engineer. For each listed part, give its typical supply current from the manufacturer datasheet at the stated rail voltage: peak_ma (worst-case instantaneous current, e.g. radio TX burst at the product TX power, ADC conversion, sensor start-up; >= active_ma), active_ma (current in its normal operating mode for this product; for radios use average current while streaming/advertising as the use case implies, not TX peak unless it transmits continuously) and sleep_ua (lowest mode the product would use between activity; 0 if always on). duty is the fraction of time the part is in its active mode for THIS product use case. supply is "rail" if powered from the regulated rail, "vbat" if it sits on the battery directly (chargers, fuel gauges, battery protectors). basis cites the datasheet value used (part, parameter, condition), or says "estimate" if you are not sure; confidence is high only when you know the datasheet number. Also extract battery capacity (mAh) and the runtime target (hours) from the spec; if the spec does not state them, give a typical value and set the source to "assumed" with your reasoning in battery_basis / runtime_basis. If the product is not battery powered (wall adapter, 12/24 V bus, USB-only), set battery_powered false, battery_mah 0 and runtime_target_h 0. Give the worst-case ambient temperature around the board (ambient_c) from the spec, or a typical value for the use case (e.g. 40 C wearable/indoor, 50-60 C sealed enclosure, 85 C industrial/automotive) with ambient_source assumed. For the regulator, give rated_iout_ma (the regulator datasheet maximum rated output current, NOT this board load), iq_ua, topology, typical efficiency (0-1) at this load, package, theta_ja_c_per_w (junction-to-ambient thermal resistance from the datasheet thermal table for that package) and tj_max_c (max operating junction temperature). Do not judge pass/fail; code does that.',
          },
          {
            role: 'user',
            content: t`Product spec: ${start.spec_text}
Requirements: ${start.requirements}
Rail voltage: ${prepare.result.rail_v} V
Regulator: ${prepare.result.regulator_json}
Parts to profile (refdes, mpn, qty, notes; dk_supply_current is the DigiKey "Current - Supply" parameter when known):
${prepare.result.parts_json}`,
          },
        ],
        model: 'claude-opus-5-5',
        temperature: 0,
        responseFormat: {
          name: 'current_profile',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              battery_powered: { type: 'boolean' },
              battery_mah: { type: 'number' },
              battery_source: { type: 'string', enum: ['spec', 'assumed'] },
              battery_basis: { type: 'string' },
              runtime_target_h: { type: 'number' },
              runtime_source: { type: 'string', enum: ['spec', 'assumed'] },
              runtime_basis: { type: 'string' },
              ambient_c: { type: 'number' },
              ambient_source: { type: 'string', enum: ['spec', 'assumed'] },
              ambient_basis: { type: 'string' },
              regulator: {
                type: 'object',
                properties: {
                  rated_iout_ma: { type: 'number' },
                  iq_ua: { type: 'number' },
                  topology: { type: 'string' },
                  efficiency: { type: 'number' },
                  package: { type: 'string' },
                  theta_ja_c_per_w: { type: 'number' },
                  tj_max_c: { type: 'number' },
                  source: { type: 'string' },
                },
                required: [
                  'rated_iout_ma',
                  'iq_ua',
                  'topology',
                  'efficiency',
                  'package',
                  'theta_ja_c_per_w',
                  'tj_max_c',
                  'source',
                ],
                additionalProperties: false,
              },
              parts: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    refdes: { type: 'string' },
                    mpn: { type: 'string' },
                    supply: { type: 'string', enum: ['rail', 'vbat'] },
                    peak_ma: { type: 'number' },
                    active_ma: { type: 'number' },
                    sleep_ua: { type: 'number' },
                    duty: { type: 'number' },
                    basis: { type: 'string' },
                    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
                  },
                  required: [
                    'refdes',
                    'mpn',
                    'supply',
                    'active_ma',
                    'sleep_ua',
                    'duty',
                    'basis',
                    'confidence',
                  ],
                  additionalProperties: false,
                },
              },
            },
            required: [
              'battery_powered',
              'ambient_c',
              'ambient_source',
              'ambient_basis',
              'battery_mah',
              'battery_source',
              'battery_basis',
              'runtime_target_h',
              'runtime_source',
              'runtime_basis',
              'regulator',
              'parts',
            ],
            additionalProperties: false,
          },
        },
      },
      { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } }
    )
    prepare.to(profile)
    const budget = fn('Power Budget', { code: codeFile('./functions/budget.js') })
    profile.to(budget)
    const log = table.insertRow('Log Power Budget', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${budget.result.run_id}`,
        stage: 'power_budget',
        status: t`${budget.result.status}`,
        detail: t`${budget.result.detail}`,
      },
    })
    budget.to(log)
    const done = response('Done', {
      body: {
        run_id: t`${budget.result.run_id}`,
        status: t`${budget.result.status}`,
        pass: budget.result.pass,
        detail: t`${budget.result.detail}`,
        failures: budget.result.failures,
        warnings: budget.result.warnings,
        runtime_h: budget.result.runtime_h,
        runtime_days: budget.result.runtime_days,
        runtime_target_h: budget.result.runtime_target_h,
        battery_mah: budget.result.battery_mah,
        battery_powered: budget.result.battery_powered,
        thermal: budget.result.thermal,
        avg_battery_ma: budget.result.avg_battery_ma,
        rail_peak_ma: budget.result.rail_peak_ma,
        regulator: budget.result.regulator,
        parts: budget.result.parts,
        method: t`${budget.result.method}`,
      },
    })
    log.to(done)
  }
)
