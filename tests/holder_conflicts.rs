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

#[test]
fn all_issue18_unique_artifacts_and_multiple_emblems_stay_unique() {
    // Holder ids for the eight attachable unique artifacts in Issue #18.
    for id in [73, 76, 82, 87, 94, 96, 97, 99] {
        let mut h = Holder::default();
        assert_eq!(h.attach(1, id), Ok(false), "first copy should attach: {id}");
        assert!(!h.accepts(1, id), "second copy should be rejected: {id}");
        assert!(h.attach(1, id).is_err(), "second copy should fail: {id}");
    }

    // Zz'Rot is catalogued as an Other item and is not dynamically attachable;
    // its core conflict rule is still the unique one-per-holder rule.
    assert!(s19sim::combat::Gear::ZzrotPortal.conflicts(s19sim::combat::Gear::ZzrotPortal));

    // Distinct emblem families all reject a second copy through Holder::fit.
    for id in [50, 61, 66, 70] {
        let mut h = Holder::default();
        assert_eq!(h.attach(1, id), Ok(false), "first emblem should attach: {id}");
        assert!(!h.accepts(1, id), "second emblem should be rejected: {id}");
        assert!(h.attach(1, id).is_err(), "second emblem should fail: {id}");
    }
}
