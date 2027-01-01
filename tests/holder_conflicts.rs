use s19sim::season::items::Holder;

#[test]
fn holder_dynamic_equipment_reuses_duplicate_conflict_rules() {
    // 25 = ordinary Infinity Edge, 115 = Radiant Infinity Edge.
    let mut ordinary = Holder::default();
    assert_eq!(ordinary.attach(1, 25), Ok(false));
    assert!(ordinary.accepts(1, 25));
    assert_eq!(ordinary.attach(1, 25), Ok(false));
    assert_eq!(ordinary.attach(1, 25), Ok(false));
    assert!(!ordinary.accepts(1, 25), "the fourth copy must hit the three-slot cap");
    assert!(ordinary.attach(1, 115).is_err(), "ordinary/radiant variants remain exclusive");

    let mut radiant = Holder::default();
    assert_eq!(radiant.attach(1, 115), Ok(false));
    assert_eq!(radiant.attach(1, 115), Ok(false));

    // 82 = Gambler's Blade; it is unique despite its legacy gear-table entry.
    let mut gambler = Holder::default();
    assert_eq!(gambler.attach(1, 82), Ok(false));
    assert!(!gambler.accepts(1, 82));
    assert!(gambler.attach(1, 82).is_err());

    // 61 = Arcanist emblem; emblem copies remain unique.
    let mut emblem = Holder::default();
    assert_eq!(emblem.attach(1, 61), Ok(false));
    assert!(!emblem.accepts(1, 61));
    assert!(emblem.attach(1, 61).is_err());

    // 40 = Thief's Gloves; it occupies all three slots.
    let mut gloves = Holder::default();
    assert_eq!(gloves.attach(1, 40), Ok(false));
    assert!(!gloves.accepts(1, 25));
    assert!(gloves.attach(1, 25).is_err());
}

#[test]
fn holder_dynamic_equipment_still_merges_components_once() {
    // 4 = gloves, 6 = sword, and their recipe is ordinary Infinity Edge (25).
    let mut h = Holder::default();
    assert_eq!(h.attach(1, 4), Ok(false));
    assert_eq!(h.attach(1, 6), Ok(true));
    assert_eq!(h.items, vec![25]);
}
