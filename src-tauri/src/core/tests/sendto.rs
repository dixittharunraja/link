// The Send To shortcuts are made by a generated PowerShell script that contains paired devices' names.
// A name must never be able to end the quoted string it sits in.

use crate::core::sendto::ps_quote;

#[test]
fn ascii_and_typographic_single_quotes_are_doubled() {
    assert_eq!(ps_quote("plain"), "'plain'");
    assert_eq!(ps_quote("it's"), "'it''s'");
    // PowerShell treats U+2018..U+201B as single quotes too.
    assert_eq!(ps_quote("a\u{2019};calc;\u{2019}"), "'a\u{2019}\u{2019};calc;\u{2019}\u{2019}'");
    for q in ['\u{2018}', '\u{2019}', '\u{201A}', '\u{201B}'] {
        assert_eq!(ps_quote(&q.to_string()), format!("'{q}{q}'"));
    }
}
