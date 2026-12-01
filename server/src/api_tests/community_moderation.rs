use super::*;

#[tokio::test]
async fn community_ban_does_not_revoke_the_account() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let friend = member(app, session(&owner)).await;
    let (_, cs) = send(
        app,
        Method::POST,
        "/api/servidores",
        Some(session(&owner)),
        json!({"nome":"CS"}),
    )
    .await;
    let server = cs["id"].as_str().unwrap();
    let token = Some(session(&owner));
    let (_, link) = send(
        app,
        Method::POST,
        &format!("/api/servidores/{server}/convites"),
        token,
        json!({"usos_max":3}),
    )
    .await;
    let invitation = format!(
        "/api/convites/{}/participar",
        link["codigo"].as_str().unwrap_or("fixture")
    );
    let join_cs = || {
        send(
            app,
            Method::POST,
            &invitation,
            Some(session(&friend)),
            json!({}),
        )
    };
    assert_eq!(join_cs().await.0, StatusCode::OK);
    let path = format!("/api/servidores/{server}/pessoas/{}", id(&friend));
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &path,
            Some(session(&friend)),
            Value::Null
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(app, Method::DELETE, &path, token, Value::Null).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(join_cs().await.0, StatusCode::OK);
    let ban = format!("{path}/banimento");
    assert_eq!(
        send(app, Method::PUT, &ban, token, json!({"banido":true}))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(join_cs().await.0, StatusCode::FORBIDDEN);
    let (status, bans) = send(
        app,
        Method::GET,
        &format!("/api/servidores/{server}/banimentos"),
        token,
        Value::Null,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bans[0]["usuario_id"], id(&friend));
    assert_eq!(
        send(
            app,
            Method::GET,
            "/api/salas",
            Some(session(&friend)),
            Value::Null
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(
        send(app, Method::PUT, &ban, token, json!({"banido":false}))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::GET,
            &format!("/api/servidores/{server}"),
            Some(session(&friend)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(join_cs().await.0, StatusCode::OK);
}

#[tokio::test]
async fn mute_blocks_old_voice_grants_and_retries_only_in_the_target_community() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let friend = member(app, session(&owner)).await;
    let token = Some(session(&owner));
    let friend_token = Some(session(&friend));
    let (server, room) = {
        let db = fixture.config.db.lock().unwrap();
        let server = crate::communities::default_id(&db).unwrap();
        let room: String = db
            .query_row(
                "SELECT id FROM salas WHERE servidor_id = ?1",
                [&server],
                |r| r.get(0),
            )
            .unwrap();
        (server, room)
    };
    fixture
        .subrooms
        .lock()
        .unwrap()
        .insert(format!("{room}:cs:ct"), vec![id(&friend).to_owned()]);
    fixture.subrooms.lock().unwrap().insert(
        format!("sc:{}:isolada", auth::id()),
        vec![id(&friend).to_owned()],
    );
    let token_path = format!("/api/salas/{room}/token");
    let (_, old) = send(app, Method::POST, &token_path, friend_token, json!({})).await;
    let mute = format!("/api/servidores/{server}/pessoas/{}/silencio", id(&friend));
    fixture.kick_status.store(503, Ordering::Relaxed);
    assert_eq!(
        send(app, Method::PUT, &mute, token, json!({"silenciado":true}))
            .await
            .0,
        StatusCode::ACCEPTED
    );
    let signal = |jwt: &str| {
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
        req
    };
    assert_eq!(
        result(app, signal(old["token"].as_str().unwrap())).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        result(app, signal(old["screen_token"].as_str().unwrap()))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    let (_, restricted) = send(app, Method::POST, &token_path, friend_token, json!({})).await;
    let signed = restricted["token"].as_str().unwrap();
    let claims = TokenVerifier::with_api_key("test_key", "test_secret")
        .verify(signed)
        .unwrap();
    assert!(
        claims
            .video
            .can_publish_sources
            .iter()
            .all(|source| source != "microphone")
    );
    assert_eq!(result(app, signal(signed)).await.0, StatusCode::NO_CONTENT);
    fixture.kick_status.store(200, Ordering::Relaxed);
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute("UPDATE livekit_desconexoes SET proxima_tentativa = 0", [])
        .unwrap();
    sleep::retry_livekit_disconnects(fixture.config.clone())
        .await
        .unwrap();
    {
        let media = fixture.member_media.lock().unwrap();
        let correct_room = default_media(&format!("{room}:cs:ct"));
        assert_eq!(
            media
                .iter()
                .filter(|call| call["room"] == correct_room)
                .count(),
            2
        );
        assert!(media.iter().all(|call| (call["room"] == correct_room
            || call["room"] == default_media("room-in-use"))
            && call["identity"] == id(&friend)));
        assert!(
            media
                .iter()
                .all(|call| call["permission"]["canPublishData"] == true)
        );
    }
    assert_eq!(
        send(app, Method::PUT, &mute, token, json!({"silenciado":false}))
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        result(app, signal(old["token"].as_str().unwrap())).await.0,
        StatusCode::NO_CONTENT
    );
}
