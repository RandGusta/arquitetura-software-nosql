const express = require("express");
const axios = require("axios");
const mongoose = require("mongoose");
const connectDB = require("./db");

const inteiroPositivo = valor => Number.isSafeInteger(valor) && valor > 0;
const pedidoSchema = new mongoose.Schema({
    produto_id: { type: Number, required: true, validate: inteiroPositivo },
    nome_produto: { type: String, required: true },
    preco_unitario: { type: Number, required: true, min: 0 },
    quantidade: { type: Number, required: true, validate: inteiroPositivo },
    total: { type: Number, required: true, min: 0 }
}, { timestamps: true });
const Pedido = mongoose.model("Pedido", pedidoSchema);

function criarApp({ model = Pedido, produtosUrl = process.env.PRODUTOS_URL || "http://localhost:3001" } = {}) {
    const app = express();
    app.use(express.json());
    app.use((erro, req, res, next) => {
        if (erro.type === "entity.parse.failed") return res.status(400).json({ erro: "JSON inválido" });
        next(erro);
    });

    app.get("/pedidos", async (req, res) => {
        try {
            res.json(await model.find().sort({ _id: 1 }));
        } catch (erro) {
            res.status(500).json({ erro: "Erro ao buscar pedidos" });
        }
    });

    app.post("/pedidos", async (req, res) => {
        const { produtoId, quantidade } = req.body || {};
        if (!inteiroPositivo(produtoId) || !inteiroPositivo(quantidade)) {
            return res.status(400).json({ erro: "produtoId e quantidade devem ser inteiros positivos" });
        }

        let produto;
        try {
            const resposta = await axios.get(`${produtosUrl}/produtos/${produtoId}`, { timeout: 3000 });
            produto = resposta.data;
            // PostgreSQL retorna NUMERIC como texto. Valida o contrato antes de persistir.
            if (produto?.id !== produtoId || typeof produto.nome !== "string" || !produto.nome.trim() ||
                !["string", "number"].includes(typeof produto.preco) ||
                String(produto.preco).trim() === "" || !Number.isFinite(Number(produto.preco)) ||
                Number(produto.preco) < 0 || !Number.isFinite(Number(produto.preco) * quantidade)) {
                throw new Error("Resposta inválida de Produtos");
            }
        } catch (erro) {
            if (erro.response?.status === 404) {
                return res.status(400).json({ erro: "Produto não encontrado" });
            }
            return res.status(503).json({ erro: "Serviço de Produtos indisponível" });
        }

        try {
            const preco = Number(produto.preco);
            const pedido = await model.create({
                produto_id: produto.id,
                nome_produto: produto.nome,
                preco_unitario: preco,
                quantidade,
                total: Math.round((preco * quantidade + Number.EPSILON) * 100) / 100
            });
            res.status(201).json(pedido);
        } catch (erro) {
            res.status(500).json({ erro: "Erro ao criar pedido" });
        }
    });

    app.get("/pedidos/:id", async (req, res) => {
        if (!/^[a-f\d]{24}$/i.test(req.params.id)) {
            return res.status(400).json({ erro: "ID de pedido inválido" });
        }
        try {
            const pedido = await model.findById(req.params.id);
            if (!pedido) return res.status(404).json({ erro: "Pedido não encontrado" });
            res.json(pedido);
        } catch (erro) {
            res.status(500).json({ erro: "Erro ao buscar pedido" });
        }
    });
    return app;
}

if (require.main === module) {
    const port = process.env.PORT || 3002;
    connectDB().then(async () => {
        await Pedido.init();
        criarApp().listen(port, () => console.log(`Pedidos rodando na porta ${port}`));
    }).catch(erro => {
        console.error("Erro ao iniciar Pedidos:", erro.message);
        process.exit(1);
    });
}

module.exports = { criarApp, Pedido };
