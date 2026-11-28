# Security

## Reporting a vulnerability

Please report it privately through [GitHub's private vulnerability reporting](https://github.com/decuyperanthony/homebridge-heatzy-thermostat/security/advisories/new), not in a public issue. You will get an answer within a week.

## What the plugin does with your data

- Your Heatzy e-mail and password stay in Homebridge's `config.json`. The plugin sends them only to Heatzy's official cloud, `https://euapi.gizwits.com`, to log in.
- They are never written to the logs, and error messages never contain them.
- The plugin stores nothing else on disk besides the accessory cache Homebridge keeps for every plugin.
- There are no analytics and no other network calls.
