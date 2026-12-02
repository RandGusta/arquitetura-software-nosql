const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { criarApp, Pedido } = require("../server");

async function iniciar(app, t) {
    const server = http.createServer(app).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise(resolve => {
        server.close(resolve);
        server.closeAllConnections();
    }));
    return { server, url: `http://127.0.0.1:${server.address().port}` };
}

test("Pedidos: contrato HTTP, validação e falhas", async t => {
    let statusProduto = 200;
    let produto = { id: 1, nome: "Teclado", preco: "150.10" };
    let consultas = 0;
    let falhaBanco = false;
    const registros = new Map();
    const produtos = await iniciar((req, res) => {
        consultas++;
        assert.equal(req.url, "/produtos/1");
        res.writeHead(statusProduto, { "Content-Type": "application/json" });
        res.end(JSON.stringify(produto));
    }, t);
    const model = {
        async create(dados) {
            if (falhaBanco) throw new Error("Banco indisponível");
            const pedido = new Pedido(dados);
            await pedido.validate();
            const registro = JSON.parse(JSON.stringify(pedido));
            registros.set(registro._id, registro);
            return registro;
        },
        find() { return { sort: async () => {
            if (falhaBanco) throw new Error("Banco indisponível");
            return [...registros.values()];
        } }; },
        async findById(id) {
            if (falhaBanco) throw new Error("Banco indisponível");
            return registros.get(id) || null;
        }
    };
    const pedidos = await iniciar(criarApp({ model, produtosUrl: produtos.url }), t);
    async function requisitar(path = "", body) {
        const resposta = await fetch(`${pedidos.url}/pedidos${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: resposta.status, body: await resposta.json() };
    }

    await t.test("valida inteiros positivos sem consultar Produtos", async () => {
        for (const body of [{}, null, { produtoId: "1", quantidade: 2 },
            { produtoId: -1, quantidade: 1 }, { produtoId: 1, quantidade: 0 },
            { produtoId: 1, quantidade: 1.5 }, { produtoId: 1, quantidade: "abc" }]) {
            assert.equal((await requisitar("", body)).status, 400);
        }
        assert.equal(consultas, 0);
        assert.equal(registros.size, 0);
    });
    await t.test("produto ausente retorna 400 e falhas HTTP retornam 503 sem gravar", async () => {
        for (const [status, esperado] of [[404, 400], [500, 503], [503, 503]]) {
            statusProduto = status;
            assert.equal((await requisitar("", { produtoId: 1, quantidade: 2 })).status, esperado);
        }
        statusProduto = 200;
        const original = produto;
        for (const resposta of [null, {}, { ...original, preco: "abc" }, { ...original, id: 2 }]) {
            produto = resposta;
            assert.equal((await requisitar("", { produtoId: 1, quantidade: 2 })).status, 503);
        }
        produto = original;
        assert.equal(registros.size, 0);
    });
    let pedidoId;
    await t.test("grava snapshot de Produto com total monetário", async () => {
        const resposta = await requisitar("", { produtoId: 1, quantidade: 3, total: 1 });
        assert.equal(resposta.status, 201);
        assert.equal(resposta.body.total, 450.3);
        assert.equal(resposta.body.preco_unitario, 150.1);
        pedidoId = resposta.body._id;
        assert.match(pedidoId, /^[a-f\d]{24}$/i);
        assert.equal((await requisitar(`/${pedidoId}`)).body._id, pedidoId);
        assert.equal((await requisitar()).body.length, 1);
    });
    await t.test("identificadores inválidos e ausentes", async () => {
        assert.equal((await requisitar("/1")).status, 400);
        assert.equal((await requisitar("/507f1f77bcf86cd799439011")).status, 404);
    });
    await t.test("falhas do banco retornam 500", async () => {
        falhaBanco = true;
        assert.equal((await requisitar()).status, 500);
        assert.equal((await requisitar(`/${pedidoId}`)).status, 500);
        assert.equal((await requisitar("", { produtoId: 1, quantidade: 1 })).status, 500);
        falhaBanco = false;
    });
    await t.test("conexão recusada retorna 503 sem gravar", async () => {
        await new Promise(resolve => produtos.server.close(resolve));
        assert.equal((await requisitar("", { produtoId: 1, quantidade: 1 })).status, 503);
        assert.equal(registros.size, 1);
    });
});

test("Schema de Pedidos exige dados válidos", () => {
    assert.ok(new Pedido({}).validateSync().errors.produto_id);
    assert.ok(new Pedido({ quantidade: 1.5 }).validateSync().errors.quantidade);
});
