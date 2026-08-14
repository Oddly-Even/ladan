-- The configured-endpoint generation is retired: every served surface is a
-- service channel's derived runtime endpoint (/mcp/runtime/{channelRef}) or a
-- code-registered system mount. `mcp_server` rows have nothing left to serve.
--
-- Guard: any remaining row is an operator-created endpoint that was never
-- adopted into a service. Dropping it silently would cut off a live
-- integration, so the upgrade REFUSES until the operator has either adopted
-- the delivery (run the migration inbox on the previous release) or deleted
-- the endpoint deliberately.
DO $$
DECLARE remaining integer;
BEGIN
  SELECT COUNT(*) INTO remaining FROM "mcp_server";
  IF remaining > 0 THEN
    RAISE EXCEPTION USING
      MESSAGE = format(
        'ladan: %s mcp_server row(s) remain. This release removes configured endpoints. Check out the previous release, adopt the deliveries via the service migration inbox (or delete the endpoints), then upgrade.',
        remaining
      );
  END IF;
END $$;
--> statement-breakpoint
DROP TABLE "mcp_server";
