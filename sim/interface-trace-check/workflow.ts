// @sim-sdk 1
import { agent, codeFile, fn, response, t, table, trigger, workflow } from '@sim/workflow-sdk'

export default workflow(
  'Interface & Traceability Check',
  {
    description:
      'Hardware-engineering checks on a finished BOM, child-callable after Build BOM in HW Design Pipeline v2. Interfaces: every digital part is on a bus the MCU has, no I2C address collisions, I2C pull-ups present, enough SPI CS / serial instances / GPIO. Requirements traceability: each numeric requirement in the spec (channels, resolution, sample rate, noise, CMRR, voltage and temperature range) is mapped to the part spec that meets it, pass / fail / unverified. Claude supplies cited facts; plain code decides every pass/fail. 0 DigiKey calls.',
  },
  () => {
    const start = trigger.start('Start', {
      inputFormat: {
        spec_text: 'string',
        requirements: 'string',
        architecture: 'string',
        bom_lines: 'string',
        run_id: 'string',
      },
    })
    const prepare = fn('Prepare', { code: codeFile('./functions/prepare.js') })
    start.to(prepare)
    const facts = agent(
      'Design Facts',
      {
        messages: [
          {
            role: 'system',
            content: `You are a senior hardware design reviewer. You supply facts with datasheet citations; you never judge pass/fail (code does that).

1) requirements: extract every NUMERIC, checkable requirement from the product spec and the requirements JSON (including its constraints text): channel count, ADC resolution (bits), sample rate (SPS), input-referred noise, CMRR, supply / input voltage range, operating temperature range, bandwidth, accuracy, and similar part-level specs. Skip power/battery/regulator current items (another check covers those), stock/sourcing rules and non-numeric items. id is R1, R2, ... parameter is a short snake_case name. comparator: min (part must be >= value), max (part must be <= value), range (the part's operating range must cover value..value_max, e.g. supply or temperature range), within (the part's value or tolerance band must fall inside value..value_max, e.g. 4.2 V +/-1% charge voltage). When the spec offers alternatives (e.g. "24-bit or 16-bit") use the least strict as the minimum. unit must be explicit; quote is the exact spec text it came from. Use value_max only for range/within (otherwise null).

2) trace: for each requirement, map the BOM part(s) that must meet it (e.g. the AFE/ADC for resolution, sample rate, noise, CMRR and channels; every active IC for operating temperature; parts on the battery for input voltage). Give that part's datasheet value converted into the SAME unit as the requirement (part_value; part_value_max for ranges, otherwise null). For capability limits use the part's best supported value (e.g. max sample rate, number of channels). For noise use the datasheet figure at the closest gain/bandwidth condition and say which. basis cites datasheet + parameter + condition; confidence is high only if you know the datasheet number.

3) parts: for each listed part that has a digital interface or control lines, give buses_supported, bus_used (the bus it uses to talk to the MCU in this design: SPI, I2C, UART, analog, GPIO, or none if it does not talk to the MCU, e.g. chargers without I2C, ESD arrays, protectors), i2c_addresses (all 7-bit addresses it can be strapped to, as hex strings like 0x36; empty if not I2C), extra_gpio (control lines beyond the bus pins and SPI chip-select: DRDY, INT, RESET, START, PWDN, EN, CE, STAT; count only those this design would wire to the MCU), basis and confidence.

4) mcu: the host MCU/SoC (refdes, mpn) with i2c_instances, spi_instances, shared_serial_instances (total SPI+I2C instances if they share hardware, else 0) and gpio_available on that package/module. other_gpio: MCU pins needed for things not in parts (LEDs, buttons, USB VBUS detect, charger STAT, battery sense), as an integer.`,
          },
          {
            role: 'user',
            content: t`Product spec: ${start.spec_text}
Requirements JSON: ${prepare.result.req_json}
Architecture: ${prepare.result.arch_json}
Active BOM parts (refdes, mpn, block, note; known_mcu / known_bus are cached datasheet facts when present, dk_interface is the DigiKey Interface parameter when known):
${prepare.result.parts_json}
Passives/connectors in the BOM: ${prepare.result.passives}`,
          },
        ],
        model: 'claude-opus-5-5',
        responseFormat: {
          name: 'design_facts',
          strict: true,
          schema: {
            type: 'object',
            properties: {
              requirements: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    parameter: { type: 'string' },
                    comparator: { type: 'string', enum: ['min', 'max', 'range', 'within'] },
                    value: { type: 'number' },
                    value_max: { type: ['number', 'null'] },
                    unit: { type: 'string' },
                    quote: { type: 'string' },
                  },
                  required: [
                    'id',
                    'parameter',
                    'comparator',
                    'value',
                    'value_max',
                    'unit',
                    'quote',
                  ],
                  additionalProperties: false,
                },
              },
              trace: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    req_id: { type: 'string' },
                    refdes: { type: 'string' },
                    mpn: { type: 'string' },
                    part_value: { type: 'number' },
                    part_value_max: { type: ['number', 'null'] },
                    unit: { type: 'string' },
                    basis: { type: 'string' },
                    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
                  },
                  required: [
                    'req_id',
                    'refdes',
                    'mpn',
                    'part_value',
                    'part_value_max',
                    'unit',
                    'basis',
                    'confidence',
                  ],
                  additionalProperties: false,
                },
              },
              parts: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    refdes: { type: 'string' },
                    mpn: { type: 'string' },
                    buses_supported: { type: 'array', items: { type: 'string' } },
                    bus_used: {
                      type: 'string',
                      enum: ['SPI', 'I2C', 'UART', 'analog', 'GPIO', 'none'],
                    },
                    i2c_addresses: { type: 'array', items: { type: 'string' } },
                    extra_gpio: { type: 'number' },
                    basis: { type: 'string' },
                    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
                  },
                  required: [
                    'refdes',
                    'mpn',
                    'buses_supported',
                    'bus_used',
                    'i2c_addresses',
                    'extra_gpio',
                    'basis',
                    'confidence',
                  ],
                  additionalProperties: false,
                },
              },
              mcu: {
                type: 'object',
                properties: {
                  refdes: { type: 'string' },
                  mpn: { type: 'string' },
                  i2c_instances: { type: 'number' },
                  spi_instances: { type: 'number' },
                  shared_serial_instances: { type: 'number' },
                  gpio_available: { type: 'number' },
                  basis: { type: 'string' },
                },
                required: [
                  'refdes',
                  'mpn',
                  'i2c_instances',
                  'spi_instances',
                  'shared_serial_instances',
                  'gpio_available',
                  'basis',
                ],
                additionalProperties: false,
              },
              other_gpio: { type: 'number' },
            },
            required: ['requirements', 'trace', 'parts', 'mcu', 'other_gpio'],
            additionalProperties: false,
          },
        },
      },
      { retry: { enabled: true, maxTries: 2, waitBetweenTriesMs: 2000 } }
    )
    prepare.to(facts)
    const check = fn('Check', { code: codeFile('./functions/check.js') })
    facts.to(check)
    const logIf = table.insertRow('Log Interfaces', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${check.result.run_id}`,
        stage: 'interfaces',
        status: t`${check.result.interfaces_status}`,
        detail: t`${check.result.interfaces_detail}`,
      },
    })
    check.to(logIf)
    const logTr = table.insertRow('Log Traceability', {
      tableId: table('stage_log'),
      data: {
        run_id: t`${check.result.run_id}`,
        stage: 'traceability',
        status: t`${check.result.traceability_status}`,
        detail: t`${check.result.traceability_detail}`,
      },
    })
    logIf.to(logTr)
    const done = response('Done', {
      body: {
        run_id: t`${check.result.run_id}`,
        status: t`${check.result.status}`,
        pass: check.result.pass,
        detail: t`${check.result.detail}`,
        failures: check.result.failures,
        warnings: check.result.warnings,
        interfaces_status: t`${check.result.interfaces_status}`,
        traceability_status: t`${check.result.traceability_status}`,
        interfaces: check.result.interfaces,
        traceability: check.result.traceability,
      },
    })
    logTr.to(done)
  }
)
