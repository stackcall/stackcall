use super::{
    community_invites::{create_community, create_invite},
    *,
};

#[tokio::test]
async fn notices_friends_and_game_are_independent_between_communities() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let dual = member(app, session(&owner)).await;
    let outsider = member(app, session(&owner)).await;
    let cs = create_community(app, &owner).await;
    let scope = format!("/api/servidores/{cs}");
    let invite = create_invite(app, &owner, &cs, json!({})).await;
    let join = format!(
        "/api/convites/{}/participar",
        invite["codigo"].as_str().unwrap()
    );
    let owner_token = Some(session(&owner));
    let dual_token = Some(session(&dual));
    assert_eq!(
        send(app, Method::POST, &join, dual_token, json!({}))
            .await
            .0,
        StatusCode::OK
    );
    {
        let db = fixture.config.db.lock().unwrap();
        assert_eq!(
            push::accepts_notice(&db, &cs, id(&owner), id(&dual)).unwrap(),
            Some(true)
        );
        assert_eq!(
            push::accepts_notice(&db, &cs, id(&owner), id(&outsider)).unwrap(),
            None
        );
    }
    assert_eq!(
        send(
            app,
            Method::PUT,
            &format!("{scope}/eu/jogo"),
            dual_token,
            json!({"jogo":"CS2"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::PUT,
            "/api/eu/jogo",
            dual_token,
            json!({"jogo":"Outro"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("{scope}/amigos/{}", id(&owner)),
            dual_token,
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("{scope}/cutucar"),
            owner_token,
            json!({"para":id(&outsider),"recado":"fora"})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("{scope}/cutucar"),
            owner_token,
            json!({"para":id(&dual),"recado":"só CS"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    let (_, galera) = send(app, Method::GET, "/api/pessoas", dual_token, Value::Null).await;
    let galera = galera.as_array().unwrap();
    assert_eq!(
        galera.iter().find(|p| p["id"] == id(&owner)).unwrap()["amigo"],
        false
    );
    let own = galera.iter().find(|p| p["id"] == id(&dual)).unwrap();
    assert_eq!(own["jogo"], "Outro");
    assert_eq!(own["cutucadas"], json!([]));
    let people = format!("{scope}/pessoas");
    let (_, scoped) = send(app, Method::GET, &people, dual_token, Value::Null).await;
    let scoped = scoped.as_array().unwrap();
    assert_eq!(scoped.len(), 2);
    assert_eq!(
        scoped.iter().find(|p| p["id"] == id(&owner)).unwrap()["amigo"],
        true
    );
    let own = scoped.iter().find(|p| p["id"] == id(&dual)).unwrap();
    assert_eq!(own["jogo"], "CS2");
    assert_eq!(own["cutucadas"][0]["servidor_id"], cs);
    assert_eq!(own["cutucadas"][0]["recado"], "só CS");
    let (_, scoped) = send(app, Method::GET, &people, dual_token, Value::Null).await;
    assert_eq!(
        scoped
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == id(&dual))
            .unwrap()["cutucadas"],
        json!([])
    );
    let (status, call) = send(
        app,
        Method::POST,
        &format!("{scope}/boras"),
        owner_token,
        json!({"recado":"CS hoje"}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(call["servidor_id"], cs);
    let (_, listed) = send(
        app,
        Method::GET,
        &format!("{scope}/boras"),
        dual_token,
        Value::Null,
    )
    .await;
    assert_eq!(listed[0]["servidor_id"], cs);
    assert_eq!(listed[0]["id"], call["id"]);
    assert_eq!(
        send(
            app,
            Method::GET,
            &format!("{scope}/boras"),
            Some(session(&outsider)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(app, Method::GET, "/api/boras", dual_token, Value::Null)
            .await
            .1,
        json!([])
    );
}

#[tokio::test]
async fn private_community_images_require_an_active_shared_membership() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let viewer = member(app, session(&owner)).await;
    let outsider = member(app, session(&owner)).await;
    let cs = create_community(app, &owner).await;
    let invite = create_invite(app, &owner, &cs, json!({"usos_max":2})).await;
    let join = format!(
        "/api/convites/{}/participar",
        invite["codigo"].as_str().unwrap()
    );
    assert_eq!(
        send(app, Method::POST, &join, Some(session(&viewer)), json!({}))
            .await
            .0,
        StatusCode::OK
    );
    let (_, subject) = send(app, Method::POST, &join, None, json!({"nome":"Só CS"})).await;
    let avatar = "a".repeat(64);
    let banner = "b".repeat(64);
    {
        let db = fixture.config.db.lock().unwrap();
        db.execute(
            "INSERT INTO midias VALUES (?1,X'01'),(?2,X'02')",
            rusqlite::params![avatar, banner],
        )
        .unwrap();
        db.execute(
            "UPDATE usuarios SET avatar=?1,banner=?2 WHERE id=?3",
            rusqlite::params![avatar, banner, id(&subject)],
        )
        .unwrap();
    }
    for hash in [&avatar, &banner] {
        let route = format!("/media/{hash}.webp");
        let media = |account: Option<&Value>| {
            let request = request(
                Method::GET,
                &route,
                account.map(session),
                Body::empty(),
                "127.0.0.1:5000".parse().unwrap(),
            );
            app.clone().oneshot(request)
        };
        assert_eq!(
            media(None).await.unwrap().status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            media(Some(&outsider)).await.unwrap().status(),
            StatusCode::NOT_FOUND
        );
        for account in [&subject, &viewer] {
            let response = media(Some(account)).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            assert_eq!(
                response.headers()[header::CACHE_CONTROL],
                "private, no-store"
            );
        }
    }
    let expel = format!("/api/servidores/{cs}/pessoas/{}", id(&viewer));
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &expel,
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        send(
            app,
            Method::GET,
            &format!("/media/{banner}.webp"),
            Some(session(&viewer)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
}
