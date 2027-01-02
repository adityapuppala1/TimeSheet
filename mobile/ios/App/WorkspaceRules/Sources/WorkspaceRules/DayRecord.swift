import Foundation

/// Somebody's day, for a widget on the home screen, the twin of DayRecord.java: what a page may hand over, and until when it may be shown. Everybody who sees the
/// phone can read it, so it has no name, no address and no reason, and there is no place for them. The widget itself is not built yet (mobile/README.md).
public struct DayRecord: Equatable {
    public enum Act: String, Codable {
        case punchIn = "in"
        case punchOut = "out"
        case none
    }

    public struct Shift: Codable, Equatable {
        /// Minutes after midnight. An end at or before the start is on the next morning.
        public let start: Int
        public let end: Int
    }

    public struct Punch: Codable, Equatable {
        public let act: Act
        /// Milliseconds.
        public let `in`: Int64?
        public let out: Int64?
    }

    public struct Leave: Codable, Equatable {
        public let name: String
        public let left: Double
    }

    private struct Message: Codable {
        let v: Int
        let day: String
        let zone: String
        let shift: Shift?
        let off: Bool
        let punch: Punch?
        let leave: [Leave]
    }

    public static let longest = 4096
    private static let leaveMost = 3
    private static let nameMost = 24
    private static let dayMilliseconds: Int64 = 86_400_000

    public let day: String
    /// The person's own zone: the workspace counts the day, the shift and the punches in it, wherever the phone is.
    public let zone: TimeZone
    public let shift: Shift?
    public let dayOff: Bool
    /// nil: nobody expects a punch from this person.
    public let punch: Punch?
    public let leave: [Leave]
    public var act: Act { punch?.act ?? .none }

    private let date: DateComponents

    /// nil: not a record.
    public init?(_ text: String) {
        guard text.utf16.count <= Self.longest, let from = try? JSONDecoder().decode(Message.self, from: Data(text.utf8)), from.v == 1 else { return nil }
        guard from.day.range(of: #"^[0-9]{4}-[0-9]{2}-[0-9]{2}\z"#, options: .regularExpression) != nil,
              from.zone.range(of: #"^[A-Za-z0-9_+/-]{1,64}\z"#, options: .regularExpression) != nil,
              let zone = TimeZone(identifier: from.zone) else { return nil }
        let parts = from.day.split(separator: "-").compactMap { Int($0) }
        let date = DateComponents(year: parts[0], month: parts[1], day: parts[2])
        guard date.isValidDate(in: Self.calendar(zone)) else { return nil }
        if let shift = from.shift, !(0..<1440).contains(shift.start) || !(0..<1440).contains(shift.end) { return nil }

        day = from.day
        self.zone = zone
        self.date = date
        shift = from.shift
        dayOff = from.off
        punch = from.punch
        var leave: [Leave] = []
        for one in from.leave.prefix(Self.leaveMost) {
            let name = Self.line(one.name)
            guard !name.isEmpty, one.left >= -999, one.left <= 999 else { return nil }
            leave.append(Leave(name: name, left: one.left))
        }
        self.leave = leave
        guard isPunchRight() else { return nil }
    }

    private func isPunchRight() -> Bool {
        guard let punch else { return true }
        let last = endsAt + Self.dayMilliseconds
        if let at = punch.in, at < startsAt - Self.dayMilliseconds || at > last { return false }
        if let out = punch.out {
            guard let at = punch.in, out >= at, out <= last else { return false }
        }
        switch punch.act {
        case .punchIn: return punch.in == nil
        case .punchOut: return punch.in != nil && punch.out == nil
        case .none: return true
        }
    }

    /// What the app keeps: put together anew from what was checked, never the text of the page.
    public var text: String {
        let message = Message(v: 1, day: day, zone: zone.identifier, shift: shift, off: dayOff, punch: punch, leave: leave)
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return (try? encoder.encode(message)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    public func isShown(at now: Int64) -> Bool { now >= startsAt && now < endsAt }

    public var startsAt: Int64 { midnight(0, 0) }

    /// Midnight, or for a shift over midnight the middle of the free time after it: until then the workspace counts the old day too.
    public var endsAt: Int64 {
        guard let shift, shift.end <= shift.start else { return midnight(1, 0) }
        return midnight(1, shift.end + (shift.start - shift.end) / 2)
    }

    private static func calendar(_ zone: TimeZone) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar
    }

    private func midnight(_ days: Int, _ minutes: Int) -> Int64 {
        let calendar = Self.calendar(zone)
        var at = date
        at.day = (date.day ?? 0) + days
        at.hour = minutes / 60
        at.minute = minutes % 60
        return Int64(((calendar.date(from: at) ?? .distantPast).timeIntervalSince1970 * 1000).rounded())
    }

    /// One short line without hidden characters.
    private static func line(_ text: String) -> String {
        var clean = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            switch scalar.properties.generalCategory {
            case .control, .format, .surrogate, .privateUse, .unassigned, .spaceSeparator, .lineSeparator, .paragraphSeparator:
                if clean.last != " " { clean.append(" ") }
            default: clean.append(scalar)
            }
        }
        let trimmed = String(clean).trimmingCharacters(in: .whitespaces)
        if trimmed.unicodeScalars.count <= nameMost { return trimmed }
        var short = String.UnicodeScalarView()
        short.append(contentsOf: trimmed.unicodeScalars.prefix(nameMost - 1))
        return String(short).trimmingCharacters(in: .whitespaces) + "\u{2026}"
    }
}
