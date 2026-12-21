"""Cairo prayer times worked out on this computer (Egyptian General Authority of Survey angles)."""
from datetime import date, datetime
from math import acos, asin, atan, atan2, cos, degrees, floor, radians, sin, tan
from zoneinfo import ZoneInfo

CAIRO = ZoneInfo("Africa/Cairo")
LAT, LON = 30.0444, 31.2357
ISHA_ANGLE = 17.5


def cairo_prayers(day: date):
    """[(name, minutes after midnight)] for the prayers that can fall on an exam day."""
    a = (14 - day.month) // 12
    y, m = day.year + 4800 - a, day.month + 12 * a - 3
    d = day.day + (153 * m + 2) // 5 + 365 * y + y // 4 - y // 100 + y // 400 - 32045 - 2451545 - LON / 360
    g, q = radians((357.529 + 0.98560028 * d) % 360), (280.459 + 0.98564736 * d) % 360
    lam = radians(q + 1.915 * sin(g) + 0.020 * sin(2 * g))
    tilt = radians(23.439 - 0.00000036 * d)
    dec = asin(sin(tilt) * sin(lam))
    right_ascension = degrees(atan2(cos(tilt) * sin(lam), cos(lam))) / 15 % 24
    equation = (q / 15 - right_ascension + 12) % 24 - 12
    offset = datetime(day.year, day.month, day.day, 12, tzinfo=CAIRO).utcoffset().total_seconds() / 3600
    noon = 12 + offset - LON / 15 - equation
    lat = radians(LAT)

    def after_noon(altitude):
        """Hours from noon until the sun is at this altitude (radians)."""
        return degrees(acos((sin(altitude) - sin(lat) * sin(dec)) / (cos(lat) * cos(dec)))) / 15

    asr = atan(1 / (1 + tan(abs(lat - dec))))
    hours = {"Dhuhr": noon, "Asr": noon + after_noon(asr), "Maghrib": noon + after_noon(radians(-0.833)),
             "Isha": noon + after_noon(radians(-ISHA_ANGLE))}
    return [(name, floor(h * 60 + 0.5)) for name, h in hours.items()]
