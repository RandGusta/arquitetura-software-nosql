const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { MongoMemoryServer } = require("mongodb-memory-server");
const pedidos = require("../pedidos/server");
const entregas = require("../entregas/server");

async function iniciar(app, t) {
    const server = http.createServer(app).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));
    return `http://127.0.0.1:${server.address().port}`;
}

test("Gateway → Pedidos → Entregas com MongoDB real", { timeout: 180000 }, async t => {
    // Instância temporária e isolada: nunca utiliza DATABASE_URL nem dados do usuário.
    const mongo = await MongoMemoryServer.create({ binary: { version: "8.2.6" } });
    t.after(() => mongo.stop());
    const conexaoPedidos = pedidos.Pedido.db.base.createConnection(mongo.getUri("pedidos_db"));
    const conexaoEntregas = entregas.Entrega.db.base.createConnection(mongo.getUri("entregas_db"));
    t.after(async () => {
        await Promise.all([conexaoPedidos.close(), conexaoEntregas.close()]);
    });
    await Promise.all([conexaoPedidos.asPromise(), conexaoEntregas.asPromise()]);
    const Pedido = conexaoPedidos.model("Pedido", pedidos.Pedido.schema);
    const Entrega = conexaoEntregas.model("Entrega", entregas.Entrega.schema);
    await Promise.all([Pedido.init(), Entrega.init()]);

    let produtoDisponivel = true;
    const produtosUrl = await iniciar((req, res) => {
        const url = new URL(req.url, "http://localhost");
        assert.equal(url.pathname, "/produtos/1");
        if (url.search) assert.deepEqual(url.searchParams.getAll("tag"), ["a", "b"]);
        res.writeHead(produtoDisponivel ? 200 : 503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: 1, nome: "Teclado", preco: "150.10" }));
    }, t);
    const pedidosUrl = await iniciar(pedidos.criarApp({ model: Pedido, produtosUrl }), t);
    const entregasUrl = await iniciar(entregas.criarApp({ model: Entrega, pedidosUrl }), t);
    const original = { ...process.env };
    process.env.PRODUTOS_URL = produtosUrl;
    process.env.PEDIDOS_URL = pedidosUrl;
    process.env.ENTREGAS_URL = entregasUrl;
    t.after(() => {
        for (const key of ["PRODUTOS_URL", "PEDIDOS_URL", "ENTREGAS_URL"]) {
            if (original[key] === undefined) delete process.env[key];
            else process.env[key] = original[key];
        }
    });
    const gatewayUrl = await iniciar(require("../gateway/server"), t);
    async function requisitar(path, method = "GET", body) {
        const resposta = await fetch(`${gatewayUrl}${path}`, {
            method, headers: { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: resposta.status, body: await resposta.json() };
    }

    let pedidoId, entregaId, rastreio;
    await t.test("Gateway preserva parâmetros sem duplicar a query", async () => {
        const resposta = await requisitar("/produtos/1?tag=a&tag=b");
        assert.equal(resposta.status, 200);
    });
    await t.test("cria pedido e persiste snapshot e timestamps no MongoDB", async () => {
        const resposta = await requisitar("/pedidos", "POST", { produtoId: 1, quantidade: 3 });
        assert.equal(resposta.status, 201);
        pedidoId = resposta.body._id;
        assert.equal(resposta.body.total, 450.3);
        assert.ok(resposta.body.createdAt);
        const documento = await Pedido.findById(pedidoId).lean();
        assert.equal(documento.produto_id, 1);
        assert.equal(documento.quantidade, 3);
        assert.equal((await requisitar(`/pedidos/${pedidoId}`)).body._id, pedidoId);
    });
    await t.test("cadastros concorrentes garantem uma entrega por pedido", async () => {
        const respostas = await Promise.all([
            requisitar("/entregas", "POST", { pedidoId, endereco: " Rua A " }),
            requisitar("/entregas", "POST", { pedido_id: pedidoId, endereco: " Rua A " })
        ]);
        assert.deepEqual(respostas.map(r => r.status).sort(), [201, 409]);
        const criada = respostas.find(r => r.status === 201).body;
        entregaId = criada._id;
        rastreio = criada.codigo_rastreio;
        assert.match(rastreio, /^[a-f\d-]{36}$/i);
        assert.equal(criada.status, "PREPARANDO");
        assert.equal(criada.endereco, "Rua A");
        assert.equal(await Entrega.countDocuments(), 1);
        const documento = await Entrega.findById(entregaId).lean();
        assert.equal(documento.pedido_id.toHexString(), pedidoId);
        assert.ok(documento.createdAt instanceof Date);
        assert.ok((await Entrega.collection.indexes()).some(i => i.unique && i.key.pedido_id === 1));
        assert.equal(await conexaoPedidos.db.collection("entregas").countDocuments(), 0);
    });
    await t.test("consulta por pedido e atualiza status por PUT e PATCH", async () => {
        assert.equal((await requisitar(`/entregas/pedido/${pedidoId}`)).body._id, entregaId);
        for (const method of ["PUT", "PATCH"]) {
            const antes = await Entrega.findById(entregaId).lean();
            const resposta = await requisitar(`/entregas/${entregaId}/status`, method, {
                status: "EM_TRANSITO", endereco: "Outro", codigo_rastreio: "outro"
            });
            assert.equal(resposta.status, 200);
            assert.equal(resposta.body.endereco, "Rua A");
            assert.equal(resposta.body.codigo_rastreio, rastreio);
            assert.equal(resposta.body.status, "EM_TRANSITO");
            assert.ok(new Date(resposta.body.updatedAt) >= antes.updatedAt);
        }
    });
    await t.test("preparação preenche rastreio ausente e preserva os existentes", async () => {
        await entregas.prepararBanco(Entrega);
        const documento = await Entrega.findById(entregaId).lean();
        assert.equal(documento.codigo_rastreio, rastreio);
        await Entrega.collection.updateOne({ _id: documento._id }, {
            $unset: { codigo_rastreio: "" }
        });
        await entregas.prepararBanco(Entrega);
        rastreio = (await Entrega.findById(entregaId).lean()).codigo_rastreio;
        assert.match(rastreio, /^[a-f\d-]{36}$/i);
        assert.equal((await requisitar(`/entregas/${entregaId}`)).body.codigo_rastreio, rastreio);
    });
    await t.test("documentos continuam disponíveis após reconectar os bancos", async () => {
        await Promise.all([conexaoPedidos.close(), conexaoEntregas.close()]);
        await Promise.all([
            conexaoPedidos.openUri(mongo.getUri("pedidos_db")),
            conexaoEntregas.openUri(mongo.getUri("entregas_db"))
        ]);
        assert.equal((await requisitar(`/pedidos/${pedidoId}`)).body._id, pedidoId);
        assert.equal((await requisitar(`/entregas/${entregaId}`)).body.codigo_rastreio, rastreio);
        assert.equal((await requisitar("/entregas")).body.length, 1);
    });
    await t.test("falhas não criam documentos órfãos", async () => {
        produtoDisponivel = false;
        assert.equal((await requisitar("/pedidos", "POST", { produtoId: 1, quantidade: 1 })).status, 503);
        assert.equal((await requisitar("/entregas", "POST", {
            pedidoId: "507f1f77bcf86cd799439011", endereco: "Rua B"
        })).status, 400);
        assert.equal(await Pedido.countDocuments(), 1);
        assert.equal(await Entrega.countDocuments(), 1);
    });
});
