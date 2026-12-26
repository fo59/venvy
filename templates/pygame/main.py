import pygame

from game.player import Player

SIZE = (800, 600)


def main() -> None:
    pygame.init()
    screen = pygame.display.set_mode(SIZE)
    pygame.display.set_caption("Game")
    clock = pygame.time.Clock()
    player = Player(SIZE[0] / 2, SIZE[1] / 2)

    while not any(event.type == pygame.QUIT for event in pygame.event.get()):
        seconds = clock.tick(60) / 1000
        player.update(pygame.key.get_pressed(), seconds)
        screen.fill("black")
        player.draw(screen)
        pygame.display.flip()
    pygame.quit()


if __name__ == "__main__":
    main()
