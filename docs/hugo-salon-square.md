# Square Bookings for partner salons

Connect one participating Square merchant per worker with [buyer-level appointment access](https://developer.squareup.com/docs/bookings-api/use-the-api). The merchant must authorize Hugo. A salon's public booking page alone does not grant API access. Square venues use the official API and never dispatch the same booking through a browser.

## Settings

Set `HUGO_WEB_ENABLED=1`. Supply the merchant's access token in the server secret `HUGO_SALON_SQUARE_TOKEN` and explicitly set `HUGO_SALON_SQUARE_ENV` to `production` for a live merchant or `sandbox` for isolated testing. Cloud workers reject sandbox credentials by environment selection. Use a scoped OAuth grant and arrange token renewal outside this adapter. The required [Square permissions](https://developer.squareup.com/docs/oauth-api/square-permissions) are `MERCHANT_PROFILE_READ`, `ITEMS_READ`, `APPOINTMENTS_BUSINESS_SETTINGS_READ`, `APPOINTMENTS_READ`, `APPOINTMENTS_WRITE` and `CUSTOMERS_WRITE`. Avoid seller-level override privileges.

Add the venue to the JSON array in `HUGO_SALON_VENUES`. Replace every example value with merchant-approved details.

```json
[
  {
    "id": "example-cuts",
    "name": "Example Cuts",
    "area": "Downtown",
    "timeZone": "America/Vancouver",
    "currency": "CAD",
    "durationMinutes": 30,
    "url": "https://square.site/book/SHOP/example-cuts",
    "square": {
      "locationId": "SHOP",
      "serviceVariationId": "CUT",
      "teamMemberId": "SAM",
      "noDeposit": true
    }
  }
]
```

- Copy the exact `booking_site_url` from the [location booking profile](https://developer.squareup.com/reference/square/bookings-api/RetrieveLocationBookingProfile). Use a public HTTPS URL without query parameters or fragments.
- Check the shop name and area with the merchant. The [location](https://developer.squareup.com/reference/square/locations-api/retrieve-location) must be active, bookable online and match the configured currency and time zone. The [business](https://developer.squareup.com/reference/square/objects/BusinessBookingProfile) must accept appointments automatically at its location.
- Use the [variation ID](https://developer.squareup.com/reference/square/objects/CatalogItemVariation) for a bookable Haircut or Standard Haircut service with a Regular, Standard, Haircut or Standard Haircut variation. The pilot requires a fixed CAD or USD price, a matching service duration and no location-specific price override. Select the individual staff member authorized for that service.
- Set `noDeposit` to true only after the merchant verifies payment at the shop, no prepayment or card hold, and no booking, cancellation or no-show fee. Square's [appointment settings](https://developer.squareup.com/reference/square/objects/BusinessAppointmentSettings) and variation fee are checked at runtime. The [custom cancellation policy](https://developer.squareup.com/reference/square/enums/BusinessAppointmentSettingsCancellationPolicy) must be blank, “No cancellation fee.” or “No cancellation or no-show fee.” Remove the venue immediately if terms change. The adapter cannot independently verify every off-platform deposit policy.

## What happens when booking

Hugo requests the business policy, booking profile, location, service and [availability](https://developer.squareup.com/reference/square/bookings/search-availability) concurrently. Square requires at least a 24-hour search interval. Hugo filters results back to the requested window and the configured barber. It checks all five again before sending any personal data. The service version, price and start must still match the offer.

Once the request passes Hugo's final check, Square receives a name and phone number to [create a customer profile](https://developer.squareup.com/reference/square/customers/create-customer). Hugo sends the profile ID for the [appointment](https://developer.squareup.com/reference/square/bookings/create-booking). It does not search the merchant's other customers, change existing profiles or process payments. Separate requests can produce duplicate profiles, and a customer profile can remain if booking fails.

The two writes use distinct idempotency keys. They are stable for the same offer, contact and token. Hugo accepts only a matching `ACCEPTED` receipt, including the booking ID, customer, time, location, staff member, service version and duration. A timeout, pending response or conflicting receipt after submission leaves the outcome uncertain. Verify with the shop before trying again.

Run `node --import tsx --test tests/salon-square.test.ts` for simulated API checks. They create no real customer profiles or appointments. For optional calendar support, see [Google Calendar setup](hugo-salon-calendar.md).
