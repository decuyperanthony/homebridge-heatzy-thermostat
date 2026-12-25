# homebridge-heatzy-thermostat

[![CI](https://github.com/decuyperanthony/homebridge-heatzy-thermostat/actions/workflows/ci.yml/badge.svg)](https://github.com/decuyperanthony/homebridge-heatzy-thermostat/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/homebridge-heatzy-thermostat)](https://www.npmjs.com/package/homebridge-heatzy-thermostat)
[![Node](https://img.shields.io/badge/node-22%20%7C%2024%20%7C%2026-339933)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A [Homebridge](https://homebridge.io) plugin that puts your [Heatzy](https://heatzy.com) fil-pilote modules in Apple Home as **thermostats**, so you can switch electric radiators between Confort, Eco and Off from the Home app, Siri, scenes and automations.

| Apple Home                   | Heatzy                                                    |
| ---------------------------- | --------------------------------------------------------- |
| **Chauffer** (Heat)          | Confort                                                   |
| **Refroidir** (Cool)         | Eco, the real fil-pilote Eco (about 3.5 °C below Confort) |
| **Auto**                     | The Heatzy programme set in the Heatzy app                |
| **Éteint** (Off)             | Off                                                       |
| Optional **Hors-gel** switch | Frost protection                                          |

"Refroidir" never starts an air conditioner: HomeKit thermostats simply have no better word for a lower setting.

## Features

- **Finds your modules by itself** from your Heatzy account. Modules added or removed in the Heatzy app follow within a few hours.
- **Honest state.** If the Heatzy cloud cannot be reached for a few minutes, Apple Home shows "No response" instead of a stale or guessed mode. Commands that fail are reported the same way, and Homebridge never crashes.
- **Gentle with the cloud.** One shared login, renewed before it expires. Polling every 60 s by default, backing off up to 10 minutes while the cloud is down. Quick taps in a row are sent one after the other, and the last one wins.
- **Keeps your Home setup.** Accessory identifiers are stable, so rooms, names and scenes survive updates.
- **Private.** Your credentials only go to Heatzy's official cloud (`euapi.gizwits.com`) and are never logged. No analytics.

## Requirements

- A Heatzy **Pilote V2 or later** (the Heatzy app lists them as `Pilote_Soc`). Pilote V1 modules use another protocol and are not supported.
- Homebridge 1.8 or 2.x, on Node.js 22, 24 or 26.

## Installation

In the Homebridge UI, open **Plugins**, search for **Heatzy Thermostat**, install it, then fill in your Heatzy e-mail and password in its settings.

Or from a terminal:

```bash
npm install -g homebridge-heatzy-thermostat
```

## Configuration

The settings screen in the Homebridge UI writes this for you. By hand, add a platform to `config.json`:

```json
{
  "platforms": [
    {
      "platform": "HeatzyThermostat",
      "username": "you@example.com",
      "password": "your Heatzy password"
    }
  ]
}
```

| Key                    | Default                  | Description                                                                                                                        |
| ---------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `username`, `password` | (required)               | Your Heatzy account. Until both are set, the plugin stays idle.                                                                    |
| `pollInterval`         | `60`                     | Seconds between two reads of each module, 30 to 3600. Changes made on the radiator or in the Heatzy app show up within this delay. |
| `comfortTemperature`   | `19`                     | The Confort temperature set on your radiators' dial. Display only (see below).                                                     |
| `comfortOverrides`     | `[]`                     | A different Confort temperature for some modules, for example `[{ "module": "Chambre", "temperature": 20 }]`. Display only.        |
| `frostSwitch`          | `false`                  | Adds a "Hors-gel" switch per radiator.                                                                                             |
| `windowSwitch`         | `false`                  | Adds a "Chauffage coupé (fenêtre)" switch per radiator (see below).                                                                |
| `exclude`              | `[]`                     | Module names or dids to hide, case-insensitive.                                                                                    |
| `roomSensors`          | `[]`                     | A Matter temperature sensor per module, to show the real temperature of the room (see below).                                      |
| `windowSensors`        | `[]`                     | A Matter contact sensor per module, a safety net for `windowSwitch` (see below).                                                   |
| `matterServerUrl`      | `ws://127.0.0.1:5580/ws` | The matter-server that holds the sensors. Only `ws://` on this machine is accepted.                                                |

### Window switch

With `windowSwitch`, each radiator gets a "Chauffage coupé (fenêtre)" switch (for example "Salon Chauffage coupé (fenêtre)"). In the Home app, create two automations on your window sensor: **opens** turns the switch on, **closes** turns it off.

- On remembers the current mode (Confort, Eco, Hors-gel, Off, or Auto when the Heatzy programme runs), then turns the radiator off.
- Off puts that mode back. The memory is saved with the accessory, so it survives a Homebridge restart.
- On twice keeps the first memory. Off without a memory does nothing.
- Choosing a mode yourself (Home app, Siri, scene, Hors-gel switch) wins: the window switch turns off and forgets, so the next opening turns the radiator off again.
- There is no delay: a window opened for 10 seconds turns the radiator off for 10 seconds.
- If the Heatzy cloud refuses the change, it is sent again at each reading until it works: a shut window never leaves the radiator off. If the cloud accepts it but still shows the old mode 5 minutes later, the mode is sent once more.
- The cloud can repeat the previous mode for minutes after a change. The plugin remembers the mode that was asked for, not that old answer.

Apple Home tells the plugin only once that a window was shut. If Homebridge was restarting at that moment, the news is lost. As a safety net, give the plugin the window's own Matter contact sensor (for example an IKEA MYGGBETT held by the matter-server, like the room sensors below):

```json
"windowSensors": [
  { "module": "Salon", "nodeId": 16 }
]
```

The heating then comes back within two minutes when the sensor says the window is shut. The sensor never cuts the heating by itself, and a switch turned on by hand with the window shut is turned off again.

### About temperatures

A fil-pilote module sends **orders** (Confort, Eco, Hors-gel, Off), not temperatures, and has no sensor. The temperature shown in Apple Home is only a hint for the current mode: Confort shows `comfortTemperature`, Eco 3.5 °C less, Hors-gel 7 °C, Off 10 °C. Changing the temperature in Apple Home does nothing: the radiator's own dial sets Confort.

### Room temperature from a Matter sensor

Optionally, give each module the Matter temperature sensor of its room (for example an IKEA TIMMERFLOTTE, which a [matter-server](https://github.com/matter-js/matterjs-server) on the same machine holds as a second admin next to Apple Home):

```json
"roomSensors": [
  { "module": "Salon", "nodeId": 9 },
  { "module": "Chambre", "nodeId": 8, "endpoint": 1 }
]
```

- `module` is the name or did of the module, `nodeId` the node of the sensor in the matter-server, `endpoint` the temperature endpoint (default 1).
- Apple Home then shows the **real temperature of the room** as the current temperature. The target temperature stays the one of the mode: the room's temperature says nothing about it.
- The sensors are read once a minute. If one does not answer for 15 minutes, or answers with a value that is not a temperature, the thermostat shows the temperature of its mode again, as without sensors. Nothing else changes: the modes are still sent to the radiator the same way.

### Siri

Siri only knows the HomeKit words: heat, cool, auto and off. It does not know "Confort": in testing, "mets le radiateur sur confort" selected Auto. For reliable voice control, create scenes in the Home app named "Confort" and "Éco".

## Troubleshooting

| Symptom                                                                        | What to check                                                                                                                            |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| "Not configured yet" in the logs                                               | Add your Heatzy e-mail and password in the plugin settings.                                                                              |
| "Cannot list the Heatzy modules … HTTP 400 (user not exist or password wrong)" | Your Heatzy credentials. Try them in the Heatzy app.                                                                                     |
| "No response" in Apple Home                                                    | The Heatzy cloud or your internet connection is down. The plugin retries on its own; the logs say when a module "answers again".         |
| "reports an unknown mode"                                                      | The module is probably a Pilote V1, which is not supported.                                                                              |
| A radiator does not follow the Heatzy programme any more                       | Choosing Chauffer, Refroidir or Éteint stops the programme on purpose, so it cannot override your choice. Choose Auto to start it again. |

## How it works

```mermaid
flowchart LR
  home["Apple Home, Siri"] <-->|HAP| platform
  subgraph plugin [homebridge-heatzy-thermostat]
    platform["HeatzyPlatform<br/>validates the config"] --> core["HeatzyPlugin<br/>discovery"]
    core --> accessory["HeatzyAccessory<br/>thermostat, frost switch"]
    accessory -->|"plan of commands"| domain["domain/<br/>pure mapping"]
    accessory --> store["DeviceStore<br/>state and freshness"]
    poller["Poller<br/>pacing and backoff"] --> store
    accessory --> client
    poller --> client
    core --> client["HeatzyClient<br/>Result and Zod"]
  end
  client <-->|HTTPS| cloud["Heatzy cloud<br/>euapi.gizwits.com"]
```

- **`domain/`** is pure TypeScript with no Homebridge import: the mapping between fil-pilote modes and HomeKit states, and the list of writes a choice in Apple Home needs. Most of the behaviour is tested there, without any network.
- **`HeatzyClient`** never throws. Every call returns a `Result`, and every response is validated with [Zod](https://zod.dev) before use. The credentials live in private class fields, so they cannot leak through a logged object.
- **`DeviceStore`** knows how fresh each module's state is. Past five poll intervals (five minutes at least), reads answer "No response". After a command, polling leaves the module alone for 15 s, so the Home app does not flicker back while the cloud catches up.
- **`Poller`** paces the reads, doubles the delay after each round where every module failed, and logs changes ("cannot read", "answers again") rather than every failure.
- **`HeatzyPlatform`** checks the config and does nothing more until it is valid, as [Homebridge verification](https://github.com/homebridge/plugins/wiki/Verified-Plugins) requires.

### Lessons from real hardware

The first version was tested on real radiators and **did nothing**: every command was answered `200 OK`, and no radiator changed. The plugin sent the mode and "programme off" in one write, `{ mode: 1, timer_switch: 0 }`. Pilote_Soc modules accept such a write, then silently ignore all of it. Two rules came out of it:

1. **One attribute per write, the mode as a string** (`"eco"`, not `1`). The client's only write method takes a single `Command`, so a mixed write cannot even be written.
2. **Trust the device, not the status code.** The fake Heatzy cloud used in the tests reproduces this behaviour, and a named regression test checks that no write ever mixes attributes.

## Development

```bash
pnpm install
pnpm test            # unit and integration tests (Vitest)
pnpm smoke           # builds, then runs the real Homebridge binary with the plugin
pnpm lint && pnpm typecheck && pnpm format:check
```

| Level       | Where                 | What                                                                  |
| ----------- | --------------------- | --------------------------------------------------------------------- |
| Unit        | `src/**/*.test.ts`    | Domain, config, client, store, poller, with fakes and a manual clock  |
| Integration | `test/plugin.test.ts` | Real HAP-NodeJS characteristics against a fake Heatzy cloud over HTTP |
| Smoke       | `test/smoke/`         | The real Homebridge binary on `dist/`, configured and not             |

CI runs everything on Node 22, 24 and 26, with coverage thresholds. TypeScript is strict, and ESLint enforces the house rules: no `any`, no type assertions, `type` over `interface`, arrow functions. Contributions are welcome, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Disclaimer

This project is not affiliated with Heatzy. It uses the same public cloud API as the Heatzy app.

## License

[MIT](LICENSE) © Anthony de Cuyper
