use super::*;

#[test]
fn restricted_create_receipt_replays_only_matching_live_session() -> Result<()> {
    let host = SessionHost::new(OrphanPolicy {
        lease_ms: 1,
        grace_ms: 1,
    });
    let path = PathBuf::from("controller-policy.json");
    let binding = || RestrictedCreateBinding {
        cwd: PathBuf::from("replica"),
        model: Some("configured-model".into()),
        owner: Some("bridge:request".into()),
        client_kind: None,
        client_session_id: None,
        always_approve: false,
    };
    let mut registry = host
        .registry
        .lock()
        .map_err(|_| anyhow::anyhow!("session registry lock was poisoned"))?;
    assert!(
        registry
            .replay_restricted_create(&path, &binding())?
            .is_none()
    );
    let session = Arc::new(super::super::tests::test_session(SessionPhase::Running));
    let handle = session.state()?.session;
    registry
        .sessions
        .insert(handle.clone(), Arc::clone(&session));
    registry.restricted_creates.insert(
        path.clone(),
        RestrictedCreateReceipt {
            binding: binding(),
            handle: handle.clone(),
        },
    );
    assert_eq!(
        registry
            .replay_restricted_create(&path, &binding())?
            .context("matching receipt should return the live session")?
            .session,
        handle
    );
    let different = RestrictedCreateBinding {
        model: Some("unrelated-model".into()),
        ..binding()
    };
    assert!(
        registry
            .replay_restricted_create(&path, &different)
            .is_err()
    );
    assert_eq!(registry.sessions.len(), 1);
    assert!(registry.remove_session(&handle, &session));
    assert!(
        registry
            .replay_restricted_create(&path, &binding())
            .is_err()
    );
    assert!(
        registry
            .replay_restricted_create(Path::new("another-policy.json"), &binding())?
            .is_none()
    );
    Ok(())
}
