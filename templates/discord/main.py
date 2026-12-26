import os

from dotenv import load_dotenv

from bot.client import bot


def main() -> None:
    load_dotenv()
    token = os.getenv("DISCORD_BOT_TOKEN")
    if not token:
        raise SystemExit("Create a bot at discord.com/developers and put its token in .env")
    bot.run(token)


if __name__ == "__main__":
    main()
