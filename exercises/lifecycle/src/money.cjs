const BASE = 450;
const PER_KM = 118.4;
const BOOKING_FEE = 75;
const CATEGORY_MULTIPLIER = { standard: 1, comfort: 1.35 };

function round2(value) {
  return Math.round(value * 100) / 100;
}

// Fare in naira, as shown on receipts.
function fare(category, km, toll = 0) {
  const distance = round2((BASE + PER_KM * km) * CATEGORY_MULTIPLIER[category]);
  return round2(distance + BOOKING_FEE + toll);
}

function toMinor(amount) {
  return Math.round(amount * 100);
}

function driverShare(amountMinor) {
  return Math.round(amountMinor * 0.8);
}

module.exports = { fare, toMinor, driverShare };
