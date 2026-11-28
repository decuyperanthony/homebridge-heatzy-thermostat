# homebridge-heatzy-thermostat

Our own Homebridge plugin for Heatzy fil-pilote modules (Pilote V2 and later),
written after auditing the existing Heatzy plugins.

Each module appears in Apple Home as a **thermostat**:

| Apple Home | Heatzy                                         |
| ---------- | ---------------------------------------------- |
| Chauffer   | Confort                                        |
| Refroidir  | Eco (the real fil-pilote Eco, Confort −3.5 °C) |
| Auto       | Heatzy programme on                            |
| Éteint     | Off                                            |

Optional: a "Hors-gel" switch per radiator (`frostSwitch: true`).
The temperature shown is only the nominal temperature of the mode: a
fil-pilote module has no sensor, and the radiator's own dial sets Confort.

## Why not an existing plugin

- No runtime dependency (built-in `fetch`), Homebridge 1.8+ and 2.x, Node 20/22/24.
- Modules are found automatically from the Heatzy account.
- Cloud or network down: commands fail cleanly ("No response" in Apple Home)
  instead of crashing Homebridge, and polling backs off up to 10 minutes.
- One shared login, token refreshed 5 minutes before expiry, re-login on 9004.
- Credentials only go to `euapi.gizwits.com` and are never logged.

## Test

```bash
npm install
npm test        # 21 tests against a fake Heatzy cloud
npm run smoke   # starts the real Homebridge binary with the plugin
```

## Try it on a Mac

```bash
npm install -g homebridge            # Homebridge itself
cd homebridge-heatzy-thermostat && npm install
homebridge -P "$(pwd)"               # first run creates ~/.homebridge
```

Then add the platform to `~/.homebridge/config.json` (keep this file out of git):

```json
{
  "platforms": [
    {
      "platform": "HeatzyThermostat",
      "username": "<heatzy e-mail>",
      "password": "<heatzy password>"
    }
  ]
}
```

Restart `homebridge -P "$(pwd)"` and scan the QR code it prints in Apple Home.

## Config

| Key                    | Default |                              |
| ---------------------- | ------- | ---------------------------- |
| `username`, `password` | —       | Heatzy account               |
| `pollInterval`         | 60      | seconds, minimum 30          |
| `comfortTemperature`   | 19      | display only                 |
| `frostSwitch`          | false   | adds a Hors-gel switch       |
| `exclude`              | []      | module names or dids to hide |
