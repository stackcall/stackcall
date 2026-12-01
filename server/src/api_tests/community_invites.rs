use super::*;

pub(super) async fn create_community(app: &Router, owner: &Value) -> String {
    let (status, created) = send(
        app,
        Method::POST,
        "/api/servidores",
        Some(session(owner)),
        json!({"nome":"CS"}),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    created["id"].as_str().unwrap().to_owned()
}

pub(super) async fn create_invite(app: &Router, owner: &Value, server: &str, body: Value) -> Value {
    let (status, invite) = send(
        app,
        Method::POST,
        &format!("/api/servidores/{server}/convites"),
        Some(session(owner)),
        body,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED);
    invite
}

#[tokio::test]
async fn community_invites_preserve_the_session_and_only_consume_one_use() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let friend = member(app, session(&owner)).await;
    let server = create_community(app, &owner).await;
    let invite = create_invite(app, &owner, &server, json!({})).await;
    let code = invite["codigo"].as_str().unwrap();
    let root = format!("/api/convites/{code}");
    let (status, preview) = send(app, Method::GET, &root, None, Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(preview["servidor_id"], server);
    assert_eq!(preview["servidor_nome"], "CS");
    let (status, legacy) = send(
        app,
        Method::POST,
        &format!("{root}/aceitar"),
        None,
        json!({"nome":"Visitante"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(legacy["codigo"], "atualizacao_necessaria");
    let join = format!("{root}/participar");
    let invalid = "a".repeat(64);
    assert_eq!(
        send(
            app,
            Method::POST,
            &join,
            Some(&invalid),
            json!({"nome":"Visitante"})
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    let use_link = || send(app, Method::POST, &join, Some(session(&friend)), json!({}));
    let (first, second) = tokio::join!(use_link(), use_link());
    for (status, body) in [first, second] {
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["usuario"]["id"], id(&friend));
        assert_eq!(body["servidor_id"], server);
        assert!(body.get("sessao").is_none());
    }
    let mut foreign = passkey_request(&join, Some(session(&friend)), None, json!({}));
    foreign
        .headers_mut()
        .insert(header::ORIGIN, "https://outside.test".parse().unwrap());
    assert_eq!(result(app, foreign).await.0, StatusCode::FORBIDDEN);
    assert_eq!(
        result(app, passkey_request(&join, Some(&invalid), None, json!({})))
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let (status, web) = result(
        app,
        passkey_request(&join, Some(session(&friend)), None, json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(web["usuario"]["id"], id(&friend));
    assert!(web.get("sessao").is_none());
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/pessoas/{}", id(&friend)),
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let db = fixture.config.db.lock().unwrap();
    let uses: i64 = db
        .query_row(
            "SELECT usos FROM convites WHERE id = ?1",
            [invite["id"].as_str().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    let devices: i64 = db
        .query_row(
            "SELECT count(*) FROM sessoes WHERE usuario_id = ?1",
            [id(&friend)],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!((uses, devices), (1, 1));
}

#[tokio::test]
async fn new_accounts_are_only_visible_in_the_invited_community() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let server = create_community(app, &owner).await;
    let legacy_room: String = fixture
        .config
        .db
        .lock()
        .unwrap()
        .query_row(
            "SELECT id FROM salas WHERE servidor_id <> ?1",
            [&server],
            |r| r.get(0),
        )
        .unwrap();
    let managed = format!("/api/servidores/{server}/convites");
    assert_eq!(
        send(
            app,
            Method::POST,
            &managed,
            Some(session(&owner)),
            json!({"sala_id":legacy_room})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    let invite = create_invite(
        app,
        &owner,
        &server,
        json!({"tipo":"convidado","usos_max":1}),
    )
    .await;
    let join = format!(
        "/api/convites/{}/participar",
        invite["codigo"].as_str().unwrap()
    );
    assert_eq!(
        send(app, Method::POST, &join, Some(session(&owner)), json!({}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    let attempt = |name| send(app, Method::POST, &join, None, json!({"nome":name}));
    let (first, second) = tokio::join!(attempt("Uma visita"), attempt("Outra visita"));
    let (success, failure) = if first.0 == StatusCode::CREATED {
        (first, second)
    } else {
        (second, first)
    };
    let (status, visit) = success;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(visit["servidor_id"], server);
    assert_eq!(failure.0, StatusCode::NOT_FOUND);
    assert!(visit["usuario"]["convidado_ate"].is_number());
    let (_, visible) = send(
        app,
        Method::GET,
        "/api/servidores",
        Some(session(&visit)),
        Value::Null,
    )
    .await;
    assert_eq!(visible.as_array().unwrap().len(), 1);
    assert_eq!(visible[0]["id"], server);
    assert_eq!(
        send(
            app,
            Method::GET,
            "/api/salas",
            Some(session(&visit)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    let (_, people) = send(
        app,
        Method::GET,
        "/api/pessoas",
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    assert!(
        people
            .as_array()
            .unwrap()
            .iter()
            .all(|p| p["id"] != id(&visit))
    );
    let fixed = create_invite(app, &owner, &server, json!({})).await;
    let fixed_join = format!(
        "/api/convites/{}/participar",
        fixed["codigo"].as_str().unwrap()
    );
    assert_eq!(
        send(
            app,
            Method::POST,
            &fixed_join,
            Some(session(&visit)),
            json!({})
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn failed_community_accepts_do_not_spend_the_invite() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let friend = member(app, session(&owner)).await;
    let server = create_community(app, &owner).await;
    let invite = create_invite(app, &owner, &server, json!({"usos_max":3})).await;
    let invite_id = invite["id"].as_str().unwrap();
    let path = format!(
        "/api/convites/{}/participar",
        invite["codigo"].as_str().unwrap()
    );
    {
        let db = fixture.config.db.lock().unwrap();
        db.execute(
            "UPDATE usuarios SET login = 'ocupado' WHERE id = ?1",
            [id(&owner)],
        )
        .unwrap();
        db.execute(
            "INSERT INTO membros_servidor (servidor_id, usuario_id, papel, removido_em, banido_em)
            VALUES (?1, ?2, 'membro', 1, 1)",
            rusqlite::params![server, id(&friend)],
        )
        .unwrap();
    }
    assert_eq!(
        send(
            app,
            Method::POST,
            &path,
            None,
            json!({"nome":"Nova","login":"ocupado"})
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        send(app, Method::POST, &path, Some(session(&friend)), json!({}))
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    {
        let db = fixture.config.db.lock().unwrap();
        let uses: i64 = db
            .query_row(
                "SELECT usos FROM convites WHERE id = ?1",
                [invite_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(uses, 0);
        db.execute(
            "UPDATE convites SET expira_em = 0 WHERE id = ?1",
            [invite_id],
        )
        .unwrap();
    }
    assert_eq!(
        send(app, Method::POST, &path, None, json!({"nome":"Nova"}))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    let managed = format!("/api/servidores/{server}/convites/{invite_id}");
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/convites/{invite_id}"),
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &managed,
            Some(session(&owner)),
            Value::Null
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    fixture
        .config
        .db
        .lock()
        .unwrap()
        .execute(
            "UPDATE convites SET expira_em = unixepoch() + 60 WHERE id = ?1",
            [invite_id],
        )
        .unwrap();
    assert_eq!(
        send(app, Method::POST, &path, None, json!({"nome":"Nova"}))
            .await
            .0,
        StatusCode::NOT_FOUND
    );
}
