# Milestone 5: satellite imagery, MSG91 OTP, compass and tagged photos

BhoomiProof is an independent private platform, not affiliated with the Government of Karnataka.

The blueprint's roadmap ends at Milestone 4. Milestone 5 was scoped from the decisions given on 2026-12-16.

## What was built

| Area | What it does |
|---|---|
| Offline imagery | Field packs now carry **Sentinel-2 cloudless 2016 by EOX** (CC BY 4.0) in `imagery.pmtiles`, up to z15 (10 m imagery); maps over-zoom beyond that. Tiles are downloaded once into `storage/tilecache/` and reused for every pack. Tiles the provider can't serve fall back to the DEV basemap. The manifest records `imagery_source`, `imagery_license`, `imagery_attribution` and `imagery_fallback_tiles`. |
| Online imagery | `GET /api/v1/app/config` lists `map_layers` (default: Esri World Imagery, then EOX Sentinel-2 2016). Every map has a switch that cycles Esri → Sentinel-2 → plain map, and always shows the provider's attribution line. When offline the app uses the pack imagery. The choice is saved on the device. |
| Licence guard | The server refuses to pack a source whose licence forbids offline caching. That means **Esri** (online only), and **EOX 2018+** until `EOX_COMMERCIAL_LICENSE=true`. |
| MSG91 OTP | `OTP_PROVIDER=msg91` sends through the MSG91 Flow API (`POST /api/v5/flow`, `authkey` header). The phone number and code go in the JSON body, never the URL. We generate and verify the code ourselves (HMAC). If a send fails, the code is voided and the app gets `502 SMS_SEND_FAILED`. The mock with `123456` remains the default outside production. |
| Compass | Shown on Capture, Photo and offline Map. Android/iOS use `expo-location` heading (true north when known), and ask for a figure-8 calibration when accuracy is low. The web uses `deviceorientationabsolute` or iOS `webkitCompassHeading`, with a tap-to-enable on iOS. Laptops show "No compass on this device". Direction names are in English and ಕನ್ನಡ. |
| Chakbandi sides | After a perimeter walk, and on the plot screen, each side of the boundary is listed with the direction it faces outward and its length (for example "→ East side · 79.8 m"). GPS jitter is simplified first, and consecutive edges that face the same way are merged. |
| Photo tags | Each photo sends GPS, accuracy, altitude, compass heading, true or magnetic north, and compass accuracy. On Android/iOS the camera also writes GPS and direction EXIF. |
| Server cross-check | If the uploaded file has its own EXIF GPS and it is more than **100 m** from the reported position, the photo is refused with `EXIF_GPS_MISMATCH`. The distance is stored either way. |
| Watermark and EXIF | The burned-in footer now ends with "Facing NE 47°". The owner's stored copy gets EXIF: GPS, altitude, direction, accuracy, IST time (+05:30), "Sy 483/2, Kollegal, …" and Software=BhoomiProof. |
| Buyer copies | Buyers and brokers viewing a listed plot get the watermarked image with **all embedded metadata stripped**. |
| Photo pins | The plot map shows each photo as a pink pin with an arrow pointing the way the camera faced. |
| Android fix | Photos that waited in the outbox across an app restart failed to upload (ENOENT staging the file). The bytes are now copied and staged in app document storage. |

## Configuration (`.env.example`, "Milestone 5")

```
FIELDPACK_IMAGERY_PROVIDER=s2cloudless-2016   # | s2cloudless-2024 (needs EOX_COMMERCIAL_LICENSE=true) | custom | dev-basemap
FIELDPACK_IMAGERY_URL= / FIELDPACK_IMAGERY_ATTRIBUTION=   # for "custom"
ONLINE_MAP_LAYERS=esri-world-imagery,s2cloudless-2016
ESRI_API_KEY=                                  # ArcGIS Location Platform key (recommended for commercial use)
EOX_COMMERCIAL_LICENSE=false
TILE_CACHE_DIR=storage/tilecache
OTP_PROVIDER=mock                              # msg91 in production
MSG91_AUTH_KEY= / MSG91_TEMPLATE_ID= / MSG91_OTP_VAR=otp
```

Migration `008_photo_tags.sql` adds `heading_deg`, `heading_true_north`, `heading_accuracy`, `altitude_m` and `exif_gps_delta_m` to `plot_media`.

## Licensing notes (checked 2026-12-16)

- **EOX Sentinel-2 cloudless 2016** is CC BY 4.0, so commercial and offline use is fine with the credit line. The **2018 and later** mosaics are CC BY-NC-SA 4.0, so a paid app needs an EOX commercial licence. Sources: https://cloudless.eox.at/documentation/license, https://eox.at/2019/02/sentinel-2-cloudless-2018/
- **Esri World Imagery** may be displayed online with attribution. Offline caching or harvesting of its tiles outside Esri tools is not allowed, and commercial apps should use an ArcGIS Location Platform key. Sources: https://www.esri.com/content/dam/arcgisonline/docs/tou_summary.pdf, https://location.arcgis.com/help/terms-of-use/
- **MSG91 in India** needs a DLT-registered sender and a DLT-approved OTP template linked in MSG91 before `OTP_PROVIDER=msg91` goes live.

## Tests

- `npm test`: **298 passed**. New tests cover imagery provider licences, the tile cache, zoom capping, the offline refusal for Esri and EOX 2024, the MSG91 adapter (body format, errors, config), voiding a code after a failed SMS, the EXIF writer, reader and stripper, compass and chakbandi geometry, photo tags with EXIF round-trip and buyer stripping, and the EXIF GPS mismatch.
- `npm run test:e2e`: **96 passed**. New tests cover the satellite switch with attribution (tile hosts stubbed), the compass reading on Capture and Photo, chakbandi sides after a walk, the laptop "no compass" message, and a photo with its direction plus pins and sides on the plot.
- Android emulator: the compass follows the virtual magnetometer, tagged photos sync with their heading, and the plot shows "3 photos · arrows…" and the West/North/East sides.

## UAT

Start the stack the usual way (`docker compose up -d`, `npm run db:migrate`, `npm run dev`). Install `uat/BhoomiProof-M5.apk`, which talks to `http://192.168.29.29:8080`.

1. **Satellite switch.** Open any plot while online. The map shows Esri imagery with the "Tiles © Esri…" credit. Tap the 🛰 chip to switch to Sentinel-2 (EOX credit), then to 🗺 Map.
2. **Offline imagery.** Download a plot pack (Plot → Offline pack). Turn on airplane mode and open it from Offline field packs. The background is Sentinel-2 imagery and the credit reads EOX. The chip under the title shows `s2cloudless-2016`.
3. **Compass.** On New field capture, turn the phone. The rose turns and the reading (for example "North-East 47°") updates. Near metal or a magnet you should see the figure-8 calibration hint.
4. **Chakbandi.** Walk a perimeter and tap Stop. A "Boundaries (chakbandi)" card lists the North, East, South and West sides with their lengths. The plot screen shows the same card.
5. **Tagged photo.** Inside the plot, open Add geo-locked photo, face a known direction and take a photo. After sync, open the plot. You should see a pink pin with an arrow in that direction and "N photos · arrows show…". Download the photo as the owner: the EXIF shows GPS, altitude, direction and IST time, and the footer reads "Facing …".
6. **Buyer copy.** Open the same photo from a buyer account on the listing. It has no EXIF location.
7. **MSG91 (once DLT is ready).** Set `OTP_PROVIDER=msg91`, `MSG91_AUTH_KEY` and `MSG91_TEMPLATE_ID`, then restart. Request an OTP: a real SMS arrives and the screen no longer shows the test hint. With a wrong key, the app says "Could not send the SMS code".
8. **Kannada.** Settings → ಕನ್ನಡ. Direction names (ಉತ್ತರ, ಪೂರ್ವ…), the compass hints and the chakbandi card are in Kannada, ready for your review.

## Pending

- Parser tuning against real signed i-RTC, MR and Kaveri Form-15 EC PDFs. This waits for the sample files to be added to the repo.
