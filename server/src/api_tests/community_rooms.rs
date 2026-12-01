use super::*;

#[tokio::test]
async fn rooms_use_public_logical_ids_and_scope_every_sfu_grant() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let other = member(app, session(&owner)).await;
    let token = Some(session(&owner));
    let (_, community) = send(
        app,
        Method::POST,
        "/api/servidores",
        token,
        json!({"nome":"CS"}),
    )
    .await;
    let cs = community["id"].as_str().unwrap();
    let galera = crate::communities::default_id(&fixture.config.db.lock().unwrap()).unwrap();
    let (_, base) = send(app, Method::GET, "/api/salas", token, Value::Null).await;
    let a = base[0]["id"].as_str().unwrap();
    let prefix = format!("/api/servidores/{cs}/salas");
    let (_, scoped) = send(app, Method::GET, &prefix, token, Value::Null).await;
    assert_eq!(scoped[0]["nome"], "Geral");
    let b = scoped[0]["id"].as_str().unwrap();
    let (status, regular) = send(
        app,
        Method::POST,
        &format!("/api/salas/{a}/token"),
        token,
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let path = format!("{prefix}/{b}/cs2/token");
    assert_eq!(
        send(
            app,
            Method::POST,
            &path,
            Some(session(&other)),
            json!({"time":"ct"})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    let (status, team) = send(app, Method::POST, &path, token, json!({"time":"ct"})).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(regular["sala_id"], a);
    assert_eq!(team["sala_id"], format!("{b}:cs:ct"));
    for (expected, group) in [
        (format!("sc:{galera}:{a}"), regular),
        (format!("sc:{cs}:{b}:cs:ct"), team),
    ] {
        for key in ["token", "screen_token"] {
            let jwt = group[key].as_str().unwrap();
            let claims = TokenVerifier::with_api_key("test_key", "test_secret")
                .verify(jwt)
                .unwrap();
            assert_eq!(claims.video.room, expected);
            let mut req = request(
                Method::GET,
                "/internal/livekit-join",
                None,
                Body::empty(),
                "127.0.0.1:1".parse().unwrap(),
            );
            req.headers_mut()
                .insert("x-forwarded-uri", "/rtc".parse().unwrap());
            req.headers_mut().insert(
                header::AUTHORIZATION,
                format!("Bearer {jwt}").parse().unwrap(),
            );
            assert_eq!(result(app, req).await.0, StatusCode::NO_CONTENT);
        }
    }
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("{prefix}/{b}/moderacao/mover"),
            token,
            json!({"usuario_id":id(&owner), "destino_id":a})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );

    let actual = format!("sc:{cs}:{b}");
    for room in [
        actual.clone(),
        format!("{actual}:cs:ct"),
        format!("{actual}:cs:tr"),
    ] {
        fixture
            .subrooms
            .lock()
            .unwrap()
            .insert(room, vec![id(&owner).into()]);
    }
    let (_, base) = send(app, Method::GET, "/api/salas", token, Value::Null).await;
    assert_eq!(base[0]["pessoas"], 0);
    let (_, scoped) = send(app, Method::GET, &prefix, token, Value::Null).await;
    assert_eq!(scoped.as_array().unwrap().len(), 3);
    assert_eq!(scoped[0]["pessoas"], 1);
    fixture.delete_status.store(503, Ordering::Relaxed);
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("{prefix}/{b}"),
            token,
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    assert!(fixture.subrooms.lock().unwrap().contains_key(&actual));
    fixture.delete_status.store(200, Ordering::Relaxed);
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE livekit_salas_exclusoes SET proxima_tentativa = 0",
            [],
        )
        .unwrap();
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    assert!(fixture.subrooms.lock().unwrap().is_empty());
}
