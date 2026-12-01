use super::*;

#[tokio::test]
async fn community_creation_has_a_transactional_per_owner_limit() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let user = member(app, session(&owner)).await;
    let token = Some(session(&user));
    let (_, me) = send(app, Method::GET, "/api/eu", token, Value::Null).await;
    assert_eq!(me["papel_instancia"], "conta");
    assert_eq!(
        me["criacao_servidores"],
        json!({"permitido":true,"usados":0,"limite":3})
    );
    let create = |name: &str| {
        send(
            app,
            Method::POST,
            "/api/servidores",
            token,
            json!({"nome":name}),
        )
    };
    assert_eq!(create("CS").await.0, StatusCode::CREATED);
    assert_eq!(create("Música").await.0, StatusCode::CREATED);
    let (first, second) = tokio::join!(create("Jogo"), create("Filmes"));
    let (ok, conflict) = if first.0 == StatusCode::CREATED {
        (first, second)
    } else {
        (second, first)
    };
    assert_eq!(ok.0, StatusCode::CREATED);
    assert_eq!(ok.1["papel"], "dono");
    assert_eq!(ok.1["membros_convidam"], false);
    assert_eq!(conflict.0, StatusCode::CONFLICT);
    assert_eq!(conflict.1["codigo"], "limite_servidores_por_pessoa");
    assert_eq!(conflict.1["limite"], 3);
    let (_, listed) = send(app, Method::GET, "/api/servidores", token, Value::Null).await;
    assert_eq!(listed.as_array().unwrap().len(), 4);
    let (_, listed) = send(
        app,
        Method::GET,
        "/api/servidores",
        Some(session(&owner)),
        Value::Null,
    )
    .await;
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["padrao"], true);
    assert_eq!(listed[0]["nome"], "Galera teste");
    let db = fixture.config.db.lock().unwrap();
    let rooms: i64 = db
        .query_row(
            "SELECT count(*) FROM salas s JOIN servidores c ON c.id = s.servidor_id
         WHERE NOT c.padrao AND s.nome = 'Geral' AND s.ordem = 0",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(rooms, 3);
}

#[tokio::test]
async fn instance_roles_do_not_grant_community_access_or_recovery() {
    let fixture = fixture(false).await;
    let app = &fixture.app;
    let owner = join(app, &fixture.owner_code, "Dono").await;
    let owner_token = Some(session(&owner));
    let manager = member(app, session(&owner)).await;
    let manager_token = Some(session(&manager));
    let visitor = guest(app, &owner).await;
    let visitor_token = Some(session(&visitor));
    let path = "/api/instancia/config";
    let create = |token| {
        send(
            app,
            Method::POST,
            "/api/servidores",
            token,
            json!({"nome":"CS"}),
        )
    };
    assert_eq!(create(visitor_token).await.0, StatusCode::FORBIDDEN);
    let (status, created) = create(manager_token).await;
    assert_eq!(status, StatusCode::CREATED);
    let server = created["id"].as_str().unwrap();
    let detail = format!("/api/servidores/{server}");
    assert_eq!(
        send(app, Method::GET, &detail, owner_token, Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(app, Method::GET, &detail, None, Value::Null).await.0,
        StatusCode::UNAUTHORIZED
    );
    let (status, updated) = send(
        app,
        Method::PATCH,
        &detail,
        manager_token,
        json!({"nome":"Alt","membros_convidam":true}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["nome"], "Alt");
    assert_eq!(updated["membros_convidam"], true);
    let (status, blocked) = send(
        app,
        Method::DELETE,
        "/api/eu/conta",
        manager_token,
        json!({"senha_atual":"fixture"}),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(blocked["codigo"], "transferencia_comunidade_necessaria");
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/pessoas/{}", id(&manager)),
            owner_token,
            Value::Null
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    assert_eq!(
        send(
            app,
            Method::PATCH,
            path,
            manager_token,
            json!({"criacao_servidores":"admins"})
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            app,
            Method::PATCH,
            path,
            owner_token,
            json!({"criacao_servidores":"admins","max_servidores_por_pessoa":1})
        )
        .await
        .0,
        StatusCode::OK
    );
    assert_eq!(create(visitor_token).await.0, StatusCode::FORBIDDEN);
    assert_eq!(create(manager_token).await.0, StatusCode::FORBIDDEN);
    let role = format!("/api/instancia/contas/{}/cargo", id(&manager));
    assert_eq!(
        send(
            app,
            Method::PUT,
            &role,
            owner_token,
            json!({"cargo":"admin"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(create(manager_token).await.0, StatusCode::CONFLICT);
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("/api/pessoas/{}/recuperacao", id(&owner)),
            manager_token,
            json!({})
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/pessoas/{}/aparelhos", id(&owner)),
            manager_token,
            Value::Null
        )
        .await
        .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        send(
            app,
            Method::PUT,
            &role,
            owner_token,
            json!({"cargo":"conta"})
        )
        .await
        .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(create(manager_token).await.0, StatusCode::FORBIDDEN);
    let (_, info) = send(app, Method::GET, "/api/servidor", None, Value::Null).await;
    assert_eq!(info["comunidades"], true);
    assert_eq!(info["servidor_padrao_id"], TEST_DEFAULT_SERVER);

    let room: String = fixture
        .config
        .db
        .lock()
        .unwrap()
        .query_row(
            "SELECT id FROM salas WHERE servidor_id = ?1",
            [server],
            |row| row.get(0),
        )
        .unwrap();
    let (_, legacy) = send(app, Method::GET, "/api/salas", owner_token, Value::Null).await;
    assert_eq!(legacy.as_array().unwrap().len(), 1);
    assert_eq!(
        send(
            app,
            Method::POST,
            &format!("/api/salas/{room}/token"),
            owner_token,
            json!({})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(
            app,
            Method::PATCH,
            &format!("/api/salas/{room}"),
            owner_token,
            json!({"nome":"Inválido"})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        send(
            app,
            Method::DELETE,
            &format!("/api/salas/{room}"),
            owner_token,
            Value::Null
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
}
