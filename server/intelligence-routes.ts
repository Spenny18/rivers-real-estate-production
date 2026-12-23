import { parsePriceRange } from "../shared/market-price";
import type { Express, RequestHandler } from "express";
import type Database from "better-sqlite3";
import { intelligence, market } from "./intelligence-data";
import { RetsClient } from "./rets-client";

export function registerIntelligence(
  app: Express,
  auth: RequestHandler,
  db: Database.Database,
  limit: (options: {
    windowMs: number;
    max: number;
    key: string;
  }) => RequestHandler,
) {
  const root = "/api/admin/intelligence";
  const privateResponse: RequestHandler = (_, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  };
  app.get(
    root,
    auth,
    privateResponse,
    limit({ windowMs: 60000, max: 12, key: "intelligence" }),
    (_, res) => {
      try {
        res.json(intelligence(db));
      } catch {
        res.status(503).json({ message: "Unable to read intelligence data." });
      }
    },
  );
  app.get(
    root + "/market",
    auth,
    privateResponse,
    limit({ windowMs: 60000, max: 60, key: "intelligence-market" }),
    (req, res) => {
      const { district = "", community = "" } = req.query;
      if (
        typeof district !== "string" ||
        typeof community !== "string" ||
        district.length > 150 ||
        community.length > 150
      ) {
        res.status(400).json({ message: "Invalid market area." });
        return;
      }
      const price = parsePriceRange(req.query.minPrice, req.query.maxPrice);
      if (!price) {
        res.status(400).json({ message: "Invalid price range." });
        return;
      }
      try {
        res.json(market(db, district.trim(), community.trim(), price));
      } catch {
        res.status(503).json({ message: "Unable to read market data." });
      }
    },
  );
  app.get(
    root + "/listing/:mls",
    auth,
    privateResponse,
    limit({ windowMs: 60000, max: 15, key: "intelligence-listing" }),
    async (req, res) => {
      const mls = String(req.params.mls).toUpperCase();
      if (!/^[A-Z0-9]{4,18}$/.test(mls)) {
        res.sendStatus(400);
        return;
      }
      const {
        RETS_LOGIN_URL: loginUrl,
        RETS_USERNAME: username,
        RETS_PASSWORD: password,
      } = process.env;
      if (!loginUrl || !username || !password) {
        res.sendStatus(503);
        return;
      }
      const client = new RetsClient({
        loginUrl,
        username,
        password,
        userAgent: process.env.RETS_USER_AGENT || "RiversRealEstate/1.0",
        uaPassword: process.env.RETS_UA_PASSWORD,
      });
      try {
        await client.login();
        const fields = [
          "ListingId",
          "StandardStatus",
          "UnparsedAddress",
          "ListPrice",
          "ClosePrice",
          "CloseDate",
        ];
        const { rows } = await client.search({
          resource: "Property",
          class: "Property",
          query: "(ListingId=" + mls + ")",
          limit: 1,
          select: fields.join(","),
        });
        const row = rows[0];
        if (!row || row.ListingId?.toUpperCase() !== mls) {
          res.sendStatus(404);
          return;
        }
        res.json(Object.fromEntries(fields.map((k) => [k, row[k]])));
      } catch {
        res.sendStatus(502);
      } finally {
        await client.logout();
      }
    },
  );
}
