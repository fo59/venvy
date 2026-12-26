import discord
from discord import app_commands


class Bot(discord.Client):
    def __init__(self) -> None:
        super().__init__(intents=discord.Intents.default())
        self.tree = app_commands.CommandTree(self)

    async def setup_hook(self) -> None:
        await self.tree.sync()


bot = Bot()


@bot.tree.command(description="Check that the bot is alive")
async def ping(interaction: discord.Interaction) -> None:
    await interaction.response.send_message("It works")
