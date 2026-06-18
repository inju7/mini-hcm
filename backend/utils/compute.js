const { parseISO, differenceInMinutes, min, max, addDays } = require('date-fns');
const { zonedTimeToUtc, utcToZonedTime } = require('date-fns-tz');

function hhmmToParts(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return { h, m };
}

function overlapMinutes(aStart, aEnd, bStart, bEnd) {
  const start = Math.max(aStart, bStart);
  const end = Math.min(aEnd, bEnd);
  return Math.max(0, Math.round((end - start) / 60000));
}

function buildIntervals(punches) {
  const intervals = [];
  const sorted = punches.slice().sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
  let i = 0;
  while (i < sorted.length) {
    if (sorted[i].type === 'IN') {
      const inTs = new Date(sorted[i].timestamp);
      // find next OUT
      let j = i + 1;
      while (j < sorted.length && sorted[j].type !== 'OUT') j++;
      if (j < sorted.length && sorted[j].type === 'OUT') {
        const outTs = new Date(sorted[j].timestamp);
        if (outTs > inTs) intervals.push({ in: inTs, out: outTs });
        i = j + 1;
      } else {
        // unmatched IN: ignore
        break;
      }
    } else {
      i++;
    }
  }
  return intervals;
}

function computeDailySummary(punches, schedule, timezone, dateStr) {
  // dateStr: 'YYYY-MM-DD'
  const { h: sh, m: sm } = hhmmToParts(schedule.start || '09:00');
  const { h: eh, m: em } = hhmmToParts(schedule.end || '18:00');

  const shiftStartUtc = zonedTimeToUtc(`${dateStr}T${String(sh).padStart(2,'0')}:${String(sm).padStart(2,'0')}:00`, timezone);
  let shiftEndUtc = zonedTimeToUtc(`${dateStr}T${String(eh).padStart(2,'0')}:${String(em).padStart(2,'0')}:00`, timezone);
  if (shiftEndUtc <= shiftStartUtc) {
    shiftEndUtc = addDays(shiftEndUtc, 1);
  }

  const ndStartUtc = zonedTimeToUtc(`${dateStr}T22:00:00`, timezone);
  let ndEndUtc = zonedTimeToUtc(`${dateStr}T06:00:00`, timezone);
  if (ndEndUtc <= ndStartUtc) ndEndUtc = addDays(ndEndUtc, 1);

  const intervals = buildIntervals(punches);

  let totalWorkedMin = 0;
  let overlapWithShiftMin = 0;
  let ndMin = 0;

  for (const it of intervals) {
    const inMs = it.in.getTime();
    const outMs = it.out.getTime();
    totalWorkedMin += Math.round((outMs - inMs) / 60000);
    overlapWithShiftMin += overlapMinutes(inMs, outMs, shiftStartUtc.getTime(), shiftEndUtc.getTime());
    // night differential may span two ranges: ND window as above
    ndMin += overlapMinutes(inMs, outMs, ndStartUtc.getTime(), ndEndUtc.getTime());
  }

  const shiftLengthMin = Math.round((shiftEndUtc.getTime() - shiftStartUtc.getTime()) / 60000);

  const regularMin = Math.min(overlapWithShiftMin, shiftLengthMin);
  const overtimeMin = Math.max(0, totalWorkedMin - regularMin);

  let lateMin = 0;
  let undertimeMin = 0;
  if (intervals.length > 0) {
    const firstIn = intervals[0].in.getTime();
    if (firstIn > shiftStartUtc.getTime()) lateMin = Math.round((firstIn - shiftStartUtc.getTime()) / 60000);
    const lastOut = intervals[intervals.length - 1].out.getTime();
    if (lastOut < shiftEndUtc.getTime()) undertimeMin = Math.round((shiftEndUtc.getTime() - lastOut) / 60000);
  }

  return {
    totalWorkedMinutes: totalWorkedMin,
    regularMinutes: regularMin,
    overtimeMinutes: overtimeMin,
    nightDiffMinutes: ndMin,
    lateMinutes: lateMin,
    undertimeMinutes: undertimeMin
  };
}

module.exports = { computeDailySummary };
