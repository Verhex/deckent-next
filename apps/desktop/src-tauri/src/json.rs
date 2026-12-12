//! A small, strict JSON reader for the service's answers (no extra crate): RFC 8259 values, bounded nesting, no trailing content.

#[derive(Debug, Clone, PartialEq)]
pub enum Json { Null, Bool(bool), Number(f64), Text(String), List(Vec<Json>), Object(Vec<(String, Json)>) }

pub const MAX_DEPTH: usize = 64;

impl Json {
    pub fn get(&self, key: &str) -> Option<&Json> {
        match self { Json::Object(members) => members.iter().find(|(name, _)| name == key).map(|(_, value)| value), _ => None }
    }
    pub fn text(&self) -> Option<&str> { if let Json::Text(text) = self { Some(text) } else { None } }
    /// A non-negative integer that a JSON number carries exactly.
    pub fn count(&self) -> Option<u64> {
        match self { Json::Number(value) if *value >= 0.0 && value.fract() == 0.0 && *value <= 9_007_199_254_740_991.0 => Some(*value as u64), _ => None }
    }
}

/// The whole text as one JSON value, or None when it is not exactly one well-formed value.
pub fn parse(text: &str) -> Option<Json> {
    let mut reader = Reader { bytes: text.as_bytes(), at: 0 };
    let value = reader.value(0)?;
    reader.space();
    if reader.at == reader.bytes.len() { Some(value) } else { None }
}

/// A JSON string literal for `text`.
pub fn quote(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""), '\\' => out.push_str("\\\\"), '\n' => out.push_str("\\n"), '\r' => out.push_str("\\r"), '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

struct Reader<'a> { bytes: &'a [u8], at: usize }
impl Reader<'_> {
    fn space(&mut self) { while matches!(self.bytes.get(self.at), Some(b' ' | b'\t' | b'\n' | b'\r')) { self.at += 1; } }
    fn eat(&mut self, literal: &str) -> bool {
        if self.bytes[self.at..].starts_with(literal.as_bytes()) { self.at += literal.len(); true } else { false }
    }
    fn value(&mut self, depth: usize) -> Option<Json> {
        if depth > MAX_DEPTH { return None; }
        self.space();
        match *self.bytes.get(self.at)? {
            b'{' => {
                self.at += 1; let mut members = Vec::new(); self.space();
                if self.eat("}") { return Some(Json::Object(members)); }
                loop {
                    self.space(); let name = self.string()?; self.space();
                    if !self.eat(":") { return None; }
                    members.push((name, self.value(depth + 1)?)); self.space();
                    if self.eat("}") { return Some(Json::Object(members)); }
                    if !self.eat(",") { return None; }
                }
            }
            b'[' => {
                self.at += 1; let mut items = Vec::new(); self.space();
                if self.eat("]") { return Some(Json::List(items)); }
                loop {
                    items.push(self.value(depth + 1)?); self.space();
                    if self.eat("]") { return Some(Json::List(items)); }
                    if !self.eat(",") { return None; }
                }
            }
            b'"' => self.string().map(Json::Text),
            b't' if self.eat("true") => Some(Json::Bool(true)),
            b'f' if self.eat("false") => Some(Json::Bool(false)),
            b'n' if self.eat("null") => Some(Json::Null),
            b'-' | b'0'..=b'9' => self.number(),
            _ => None,
        }
    }
    fn number(&mut self) -> Option<Json> {
        let start = self.at;
        let digits = |reader: &mut Self| { let from = reader.at; while matches!(reader.bytes.get(reader.at), Some(b'0'..=b'9')) { reader.at += 1; } reader.at > from };
        self.eat("-");
        if self.eat("0") {} else if !digits(self) { return None; }
        if self.eat(".") && !digits(self) { return None; }
        if matches!(self.bytes.get(self.at), Some(b'e' | b'E')) {
            self.at += 1; if !self.eat("+") { self.eat("-"); }
            if !digits(self) { return None; }
        }
        std::str::from_utf8(&self.bytes[start..self.at]).ok()?.parse().ok().filter(|value: &f64| value.is_finite()).map(Json::Number)
    }
    fn hex4(&mut self) -> Option<u32> {
        let text = std::str::from_utf8(self.bytes.get(self.at..self.at + 4)?).ok()?;
        let value = u32::from_str_radix(text, 16).ok()?; self.at += 4; Some(value)
    }
    fn string(&mut self) -> Option<String> {
        if !self.eat("\"") { return None; }
        let mut out = String::new();
        loop {
            let byte = *self.bytes.get(self.at)?;
            match byte {
                b'"' => { self.at += 1; return Some(out); }
                b'\\' => {
                    self.at += 1; let escape = *self.bytes.get(self.at)?; self.at += 1;
                    match escape {
                        b'"' => out.push('"'), b'\\' => out.push('\\'), b'/' => out.push('/'), b'b' => out.push('\u{8}'), b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'), b'r' => out.push('\r'), b't' => out.push('\t'),
                        b'u' => {
                            let high = self.hex4()?;
                            let code = if (0xD800..0xDC00).contains(&high) {
                                if !self.eat("\\u") { return None; }
                                let low = self.hex4()?;
                                if !(0xDC00..0xE000).contains(&low) { return None; }
                                0x10000 + ((high - 0xD800) << 10) + (low - 0xDC00)
                            } else { high };
                            out.push(char::from_u32(code)?);
                        }
                        _ => return None,
                    }
                }
                0x00..=0x1f => return None,
                _ => {
                    // One UTF-8 character (the input is a &str, so it is valid UTF-8).
                    let rest = std::str::from_utf8(&self.bytes[self.at..]).ok()?;
                    let c = rest.chars().next()?; out.push(c); self.at += c.len_utf8();
                }
            }
        }
    }
}
