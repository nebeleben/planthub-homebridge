# PlantHub for Homebridge

See the plants of your [PlantHub](https://github.com/nebeleben/planthubos) in
Apple Home: soil moisture, temperature, light and battery, and an optional alert
when a plant needs water. Everything stays on your network.

## Requirements

- A PlantHub hub with firmware **newer than v1.0.0**.
- Homebridge 2.x on Node.js 22, 24 or 26, or Homebridge 1.8 on Node.js 22.

## Set up

1. Install **homebridge-planthub** from the Plugins tab of the Homebridge UI.
2. Enter the address of your hub: the IP or name you open in the browser.
3. Restart Homebridge. Every plant appears by itself.

If you use the IP address, tell your router to always give the hub the same one.

## What you see in Home

| In Home | Meaning |
|---|---|
| Humidity | Soil moisture. Apple Home has no type of its own for it. |
| Temperature, light | At the plant's sensor |
| Battery | The sensor's battery, low under 20%. Can take a day to appear. |
| "… needs water" | A contact sensor, only for plants with an alert |

Home may count soil moisture into the humidity of the room. If that bothers you,
put the plants into a room of their own.

**No Response** means there is no current reading: the hub hasn't heard the
plant's sensor for 2 hours, or Homebridge can't reach the hub.

## Needs-water alerts

Add an alert in the plugin settings: the plant's name (or number) and a moisture
limit. The contact sensor **opens** when the soil gets drier than the limit and
closes again 3 points above it. To get a message on your phone, turn on
notifications for this sensor in the Home app.

## Settings in `config.json`

```json
{
  "platform": "PlantHub",
  "name": "PlantHub",
  "host": "192.168.1.20",
  "pollInterval": 60,
  "alerts": [
    { "plant": "Monstera", "below": 25 },
    { "plant": "3", "below": 15 }
  ]
}
```

## Good to know

- Deleting a plant on the hub removes it from Home after 3 polls. A hub that is
  only offline never removes anything. After deleting the very last plant, remove
  it from the cached accessories in the Homebridge settings yourself.
- Renaming the hub, or giving it a new address, keeps rooms and automations.
- One hub per Homebridge. Plants heard by the hub's extra nodes are included.

## License

Apache-2.0
