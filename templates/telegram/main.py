import os

from dotenv import load_dotenv
from telegram.ext import Application

from bot.handlers import register


def main() -> None:
    load_dotenv()
    token = os.getenv("TELEGRAM_BOT_TOKEN")
    if not token:
        raise SystemExit("Get a token from @BotFather on Telegram and put it in .env")
    app = Application.builder().token(token).build()
    register(app)
    app.run_polling()


if __name__ == "__main__":
    main()
