import { createClient } from "redis";


const REDIS_URL =
  process.env.REDIS_URL;


let redisClient = null;

let connectionPromise = null;


/*
 * Create and return one shared
 * Redis client.
 *
 * Important:
 * Redis failure must NOT crash
 * the planner.
 */
export async function getRedisClient() {
  /*
   * Redis not configured.
   *
   * Application continues without cache.
   */
  if (!REDIS_URL) {
    return null;
  }


  /*
   * Already connected and ready.
   */
  if (
    redisClient?.isReady
  ) {
    return redisClient;
  }


  /*
   * Connection is already in progress.
   *
   * Reuse the same promise so multiple
   * concurrent requests do not create
   * multiple Redis connections.
   */
  if (connectionPromise) {
    return connectionPromise;
  }


  connectionPromise =
    connectRedis();


  try {
    return await connectionPromise;

  } finally {
    connectionPromise = null;
  }
}


/*
 * Internal Redis connection logic.
 */
async function connectRedis() {
  try {
    /*
     * Reuse existing client object
     * when possible.
     */
    if (!redisClient) {
      redisClient =
        createClient({
          url:
            REDIS_URL,

          socket: {
            connectTimeout:
              5000,

            /*
             * Limited reconnect strategy.
             *
             * Avoid endless aggressive
             * reconnect loops.
             */
            reconnectStrategy:
              (retries) => {
                if (retries >= 3) {
                  return false;
                }

                return Math.min(
                  500 * (retries + 1),
                  2000
                );
              },
          },
        });


      redisClient.on(
        "error",
        (error) => {
          console.error(
            "Redis client error:",
            error.message
          );
        }
      );


      redisClient.on(
        "connect",
        () => {
          console.log(
            "Redis connection started"
          );
        }
      );


      redisClient.on(
        "ready",
        () => {
          console.log(
            "Redis ready"
          );
        }
      );


      redisClient.on(
        "reconnecting",
        () => {
          console.warn(
            "Redis reconnecting..."
          );
        }
      );


      redisClient.on(
        "end",
        () => {
          console.warn(
            "Redis connection closed"
          );
        }
      );
    }


    /*
     * Client exists but is not open.
     */
    if (
      !redisClient.isOpen
    ) {
      await redisClient.connect();
    }


    /*
     * Final readiness check.
     */
    if (
      !redisClient.isReady
    ) {
      return null;
    }


    return redisClient;

  } catch (error) {
    console.error(
      "Redis connection failed:",
      error.message
    );


    /*
     * Clean up failed client.
     */
    try {
      if (
        redisClient?.isOpen
      ) {
        await redisClient.disconnect();
      }
    } catch {
      // Ignore cleanup failure.
    }


    redisClient = null;


    /*
     * Critical:
     * return null instead of throwing.
     *
     * Planner continues without cache.
     */
    return null;
  }
}


/*
 * Optional health check.
 *
 * Useful later for:
 * GET /api/health
 */
export async function pingRedis() {
  try {
    const client =
      await getRedisClient();


    if (!client) {
      return {
        available: false,
        message:
          "Redis unavailable or not configured",
      };
    }


    const response =
      await client.ping();


    return {
      available:
        response === "PONG",

      message:
        response,
    };

  } catch (error) {
    return {
      available: false,

      message:
        error.message,
    };
  }
}


/*
 * Graceful shutdown.
 *
 * Call during SIGINT/SIGTERM later.
 */
export async function closeRedisClient() {
  try {
    if (
      redisClient?.isOpen
    ) {
      await redisClient.quit();
    }

  } catch (error) {
    console.error(
      "Redis shutdown failed:",
      error.message
    );

  } finally {
    redisClient = null;
    connectionPromise = null;
  }
}